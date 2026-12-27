/*
 * 체스 클럽 — engine (evaluation + alpha-beta search)
 * Browser: window.ChessAI, worker: importScripts('core.js', 'ai.js'), node: require('./ai.js')
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.ChessAI = factory(root.ChessCore);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (C) {
  'use strict';

  var WHITE = C.WHITE, BLACK = C.BLACK;
  var PAWN = C.PAWN, KNIGHT = C.KNIGHT, BISHOP = C.BISHOP, ROOK = C.ROOK, QUEEN = C.QUEEN, KING = C.KING;
  var FLAG_EP = C.FLAG_EP;

  var MATE = 30000;
  var MATE_BOUND = MATE - 1000;
  var INF = 32000;

  /* =====================================================================
   * Piece-square tables (white's view, written from rank 8 down to rank 1)
   * ===================================================================== */
  var T_PAWN_MG = [
    0, 0, 0, 0, 0, 0, 0, 0,
    50, 50, 50, 50, 50, 50, 50, 50,
    10, 10, 20, 30, 30, 20, 10, 10,
    5, 5, 10, 25, 25, 10, 5, 5,
    0, 0, 0, 20, 20, 0, 0, 0,
    5, -5, -10, 0, 0, -10, -5, 5,
    5, 10, 10, -20, -20, 10, 10, 5,
    0, 0, 0, 0, 0, 0, 0, 0
  ];
  var T_PAWN_EG = [
    0, 0, 0, 0, 0, 0, 0, 0,
    80, 80, 80, 80, 80, 80, 80, 80,
    50, 50, 50, 50, 50, 50, 50, 50,
    30, 30, 30, 30, 30, 30, 30, 30,
    15, 15, 15, 15, 15, 15, 15, 15,
    5, 5, 5, 5, 5, 5, 5, 5,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0
  ];
  var T_KNIGHT = [
    -50, -40, -30, -30, -30, -30, -40, -50,
    -40, -20, 0, 0, 0, 0, -20, -40,
    -30, 0, 10, 15, 15, 10, 0, -30,
    -30, 5, 15, 20, 20, 15, 5, -30,
    -30, 0, 15, 20, 20, 15, 0, -30,
    -30, 5, 10, 15, 15, 10, 5, -30,
    -40, -20, 0, 5, 5, 0, -20, -40,
    -50, -40, -30, -30, -30, -30, -40, -50
  ];
  var T_BISHOP = [
    -20, -10, -10, -10, -10, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 10, 10, 5, 0, -10,
    -10, 5, 5, 10, 10, 5, 5, -10,
    -10, 0, 10, 10, 10, 10, 0, -10,
    -10, 10, 10, 10, 10, 10, 10, -10,
    -10, 5, 0, 0, 0, 0, 5, -10,
    -20, -10, -10, -10, -10, -10, -10, -20
  ];
  var T_ROOK = [
    0, 0, 0, 0, 0, 0, 0, 0,
    5, 10, 10, 10, 10, 10, 10, 5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    0, 0, 0, 5, 5, 0, 0, 0
  ];
  var T_QUEEN = [
    -20, -10, -10, -5, -5, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 5, 5, 5, 0, -10,
    -5, 0, 5, 5, 5, 5, 0, -5,
    0, 0, 5, 5, 5, 5, 0, -5,
    -10, 5, 5, 5, 5, 5, 0, -10,
    -10, 0, 5, 0, 0, 0, 0, -10,
    -20, -10, -10, -5, -5, -10, -10, -20
  ];
  var T_KING_MG = [
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -20, -30, -30, -40, -40, -30, -30, -20,
    -10, -20, -20, -20, -20, -20, -20, -10,
    20, 20, 0, 0, 0, 0, 20, 20,
    20, 30, 10, 0, 0, 10, 30, 20
  ];
  var T_KING_EG = [
    -50, -40, -30, -20, -20, -30, -40, -50,
    -30, -20, -10, 0, 0, -10, -20, -30,
    -30, -10, 20, 30, 30, 20, -10, -30,
    -30, -10, 30, 40, 40, 30, -10, -30,
    -30, -10, 30, 40, 40, 30, -10, -30,
    -30, -10, 20, 30, 30, 20, -10, -30,
    -30, -30, 0, 0, 0, 0, -30, -30,
    -50, -30, -30, -30, -30, -30, -30, -50
  ];

  var PHASE_W = [0, 0, 1, 1, 2, 4, 0];
  var BASE_PST_MG = [null, T_PAWN_MG, T_KNIGHT, T_BISHOP, T_ROOK, T_QUEEN, T_KING_MG];
  var BASE_PST_EG = [null, T_PAWN_EG, T_KNIGHT, T_BISHOP, T_ROOK, T_QUEEN, T_KING_EG];

  /* ---------------------------------------------------------------------
   * Evaluation weights
   * Every tunable term lives in one 43-number weight set. The defaults
   * reproduce the original hand-tuned evaluation exactly. tools/tune.mjs
   * adjusts copies of these offline; the browser only ever loads a fixed set.
   * ------------------------------------------------------------------- */
  var W_DEFAULT = {
    matP_mg: 100, matP_eg: 120,
    matN_mg: 320, matN_eg: 320,
    matB_mg: 330, matB_eg: 340,
    matR_mg: 500, matR_eg: 520,
    matQ_mg: 900, matQ_eg: 940,
    pstPawnMg: 1, pstPawnEg: 1,
    pstKnightMg: 1, pstKnightEg: 1,
    pstBishopMg: 1, pstBishopEg: 1,
    pstRookMg: 1, pstRookEg: 1,
    pstQueenMg: 1, pstQueenEg: 1,
    pstKingMg: 1, pstKingEg: 1,
    passedMg: [5, 10, 20, 35, 60, 100],
    passedEg: [10, 20, 35, 60, 100, 150],
    bishopPairMg: 32, bishopPairEg: 48,
    rookOpenMg: 16, rookOpenEg: 10,
    rookSemiMg: 8, rookSemiEg: 5,
    doubledMg: 10, doubledEg: 20,
    isolatedMg: 14, isolatedEg: 12,
    tempo: 6
  };
  var WEIGHT_BOUNDS = {
    matP_mg: [80, 120], matP_eg: [90, 150],
    matN_mg: [200, 450], matN_eg: [200, 450],
    matB_mg: [220, 460], matB_eg: [220, 470],
    matR_mg: [400, 620], matR_eg: [400, 660],
    matQ_mg: [750, 1100], matQ_eg: [750, 1150],
    pstPawnMg: [0.4, 1.8], pstPawnEg: [0.4, 1.8],
    pstKnightMg: [0.4, 1.8], pstKnightEg: [0.4, 1.8],
    pstBishopMg: [0.4, 1.8], pstBishopEg: [0.4, 1.8],
    pstRookMg: [0.4, 1.8], pstRookEg: [0.4, 1.8],
    pstQueenMg: [0.4, 1.8], pstQueenEg: [0.4, 1.8],
    pstKingMg: [0.4, 1.8], pstKingEg: [0.4, 1.8],
    bishopPairMg: [0, 80], bishopPairEg: [0, 110],
    rookOpenMg: [0, 50], rookOpenEg: [0, 40],
    rookSemiMg: [0, 30], rookSemiEg: [0, 25],
    doubledMg: [0, 40], doubledEg: [0, 60],
    isolatedMg: [0, 40], isolatedEg: [0, 40],
    tempo: [0, 20]
  };
  var SERIES_BOUNDS = { passedMg: [0, 200], passedEg: [0, 250] };

  function hasOwn(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }
  function clampNum(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function makeWeights(src) {
    src = (src && typeof src === 'object') ? src : {};
    var out = {}, k, b, def, v, i;
    for (k in WEIGHT_BOUNDS) {
      if (!hasOwn(WEIGHT_BOUNDS, k)) continue;
      b = WEIGHT_BOUNDS[k]; def = W_DEFAULT[k]; v = Number(src[k]);
      if (!isFinite(v)) v = def;
      out[k] = clampNum(v, b[0], b[1]);
    }
    for (k in SERIES_BOUNDS) {
      if (!hasOwn(SERIES_BOUNDS, k)) continue;
      b = SERIES_BOUNDS[k]; def = W_DEFAULT[k];
      var arr = Array.isArray(src[k]) ? src[k] : def, series = new Array(def.length);
      for (i = 0; i < def.length; i++) {
        v = Number(arr[i]);
        if (!isFinite(v)) v = def[i];
        series[i] = clampNum(v, b[0], b[1]);
      }
      out[k] = series;
    }
    return out;
  }

  function buildPst(scaleMg, scaleEg) {
    var outMg = [new Array(7), new Array(7)];
    var outEg = [new Array(7), new Array(7)];
    for (var c = 0; c < 2; c++) {
      for (var t = 0; t <= 6; t++) {
        outMg[c][t] = new Float64Array(128);
        outEg[c][t] = new Float64Array(128);
      }
    }
    for (var type = 1; type <= 6; type++) {
      for (var r = 0; r < 8; r++) {
        for (var f = 0; f < 8; f++) {
          var sq = (r << 4) | f;
          outMg[WHITE][type][sq] = BASE_PST_MG[type][(7 - r) * 8 + f] * scaleMg[type];
          outMg[BLACK][type][sq] = BASE_PST_MG[type][r * 8 + f] * scaleMg[type];
          outEg[WHITE][type][sq] = BASE_PST_EG[type][(7 - r) * 8 + f] * scaleEg[type];
          outEg[BLACK][type][sq] = BASE_PST_EG[type][r * 8 + f] * scaleEg[type];
        }
      }
    }
    return { mg: outMg, eg: outEg };
  }

  var ONE_SCALE = [0, 1, 1, 1, 1, 1, 1];
  var BASE_PST_88 = buildPst(ONE_SCALE, ONE_SCALE);

  var curW = null, PST_MG = null, PST_EG = null;
  var MAT_MG = null, MAT_EG = null, PASSED_MG = null, PASSED_EG = null;

  function applyWeights(w) {
    curW = w;
    MAT_MG = new Float64Array([0, w.matP_mg, w.matN_mg, w.matB_mg, w.matR_mg, w.matQ_mg, 0]);
    MAT_EG = new Float64Array([0, w.matP_eg, w.matN_eg, w.matB_eg, w.matR_eg, w.matQ_eg, 0]);
    var sm = [0, w.pstPawnMg, w.pstKnightMg, w.pstBishopMg, w.pstRookMg, w.pstQueenMg, w.pstKingMg];
    var se = [0, w.pstPawnEg, w.pstKnightEg, w.pstBishopEg, w.pstRookEg, w.pstQueenEg, w.pstKingEg];
    var pst = buildPst(sm, se);
    PST_MG = pst.mg; PST_EG = pst.eg;
    PASSED_MG = new Float64Array(8); PASSED_EG = new Float64Array(8);
    for (var r = 1; r <= 6; r++) { PASSED_MG[r] = w.passedMg[r - 1]; PASSED_EG[r] = w.passedEg[r - 1]; }
  }

  function defaultWeights() { return makeWeights(W_DEFAULT); }
  function getWeights() {
    var w = makeWeights(curW), out = {};
    for (var k in w) {
      if (!hasOwn(w, k)) continue;
      out[k] = Array.isArray(w[k]) ? w[k].slice() : w[k];
    }
    return out;
  }
  function setWeights(w) { applyWeights(makeWeights(w)); return getWeights(); }
  function resetWeights() { applyWeights(makeWeights(W_DEFAULT)); return getWeights(); }
  resetWeights();
  // Optional tuned set (browser: js/eval-weights.js loaded before this file; node: opt in explicitly).
  (function () {
    var g = typeof globalThis !== 'undefined' ? globalThis : null;
    if (g && g.ChessEvalWeights && typeof g.ChessEvalWeights === 'object') setWeights(g.ChessEvalWeights);
  })();

  var SQ88 = new Int16Array(64);
  for (var si = 0; si < 64; si++) SQ88[si] = ((si >> 3) << 4) | (si & 7);

  /* Optional NNUE-style evaluator (js/nnue.js). When attached it replaces the
     handcrafted evaluation entirely and returns centipawns from the side to
     move's point of view, exactly like evaluate() below. Node tests stay on
     the handcrafted evaluation unless they call setNNUE() explicitly. */
  var nnueEvaluator = null;
  function setNNUE(evaluator) { nnueEvaluator = evaluator || null; }
  (function () {
    var g = typeof globalThis !== 'undefined' ? globalThis : null;
    if (g && g.ChessNNUE && typeof g.ChessNNUE.isLoaded === 'function' && g.ChessNNUE.isLoaded() && typeof g.ChessNNUE.evaluate === 'function') {
      setNNUE(g.ChessNNUE);
    }
  })();

  /* Scratch buffers reused by evaluate() (evaluate is never re-entered). */
  var wPawnMask = new Int32Array(8), bPawnMask = new Int32Array(8);
  var wPawnCount = new Int32Array(8), bPawnCount = new Int32Array(8);

  /* Static evaluation, returned from the side to move's point of view (centipawns).
     An attached NNUE either replaces the handcrafted eval or adds a residual correction. */
  function evaluate(st) {
    if (nnueEvaluator) {
      var nn = nnueEvaluator.evaluate(st) | 0;
      if (typeof nnueEvaluator.isResidual === 'function' && nnueEvaluator.isResidual()) return (evaluateClassic(st) + nn) | 0;
      return nn;
    }
    return evaluateClassic(st);
  }

  function evaluateClassic(st) {
    var w = curW;
    var b = st.board, i, sq, p, t, c, s, f, r;
    for (i = 0; i < 8; i++) { wPawnMask[i] = 0; bPawnMask[i] = 0; wPawnCount[i] = 0; bPawnCount[i] = 0; }
    var wBishops = 0, bBishops = 0;

    for (i = 0; i < 64; i++) {
      sq = SQ88[i]; p = b[sq];
      if (!p) continue;
      t = p & 7;
      if (t === PAWN) {
        f = sq & 7; r = sq >> 4;
        if ((p >> 3) === WHITE) { wPawnMask[f] |= 1 << r; wPawnCount[f]++; }
        else { bPawnMask[f] |= 1 << r; bPawnCount[f]++; }
      } else if (t === BISHOP) {
        if ((p >> 3) === WHITE) wBishops++; else bBishops++;
      }
    }

    var mg = 0, eg = 0, phase = 0;
    for (i = 0; i < 64; i++) {
      sq = SQ88[i]; p = b[sq];
      if (!p) continue;
      t = p & 7; c = p >> 3;
      s = c === WHITE ? 1 : -1;
      mg += s * (MAT_MG[t] + PST_MG[c][t][sq]);
      eg += s * (MAT_EG[t] + PST_EG[c][t][sq]);
      phase += PHASE_W[t];

      if (t === PAWN) {
        f = sq & 7; r = sq >> 4;
        if (c === WHITE) {
          var bm = bPawnMask[f] | (f > 0 ? bPawnMask[f - 1] : 0) | (f < 7 ? bPawnMask[f + 1] : 0);
          if ((bm & ~((1 << (r + 1)) - 1) & 0xff) === 0) { mg += PASSED_MG[r]; eg += PASSED_EG[r]; }
        } else {
          var rr = 7 - r;
          var wm = wPawnMask[f] | (f > 0 ? wPawnMask[f - 1] : 0) | (f < 7 ? wPawnMask[f + 1] : 0);
          if ((wm & ((1 << r) - 1)) === 0) { mg -= PASSED_MG[rr]; eg -= PASSED_EG[rr]; }
        }
      } else if (t === ROOK) {
        f = sq & 7;
        var own = c === WHITE ? wPawnMask[f] : bPawnMask[f];
        var opp = c === WHITE ? bPawnMask[f] : wPawnMask[f];
        if (own === 0) {
          if (opp === 0) { mg += s * w.rookOpenMg; eg += s * w.rookOpenEg; }
          else { mg += s * w.rookSemiMg; eg += s * w.rookSemiEg; }
        }
      }
    }

    if (wBishops >= 2) { mg += w.bishopPairMg; eg += w.bishopPairEg; }
    if (bBishops >= 2) { mg -= w.bishopPairMg; eg -= w.bishopPairEg; }

    for (f = 0; f < 8; f++) {
      var wc = wPawnCount[f], bc = bPawnCount[f];
      if (wc > 1) { mg -= w.doubledMg * (wc - 1); eg -= w.doubledEg * (wc - 1); }
      if (bc > 1) { mg += w.doubledMg * (bc - 1); eg += w.doubledEg * (bc - 1); }
      var wn = (f > 0 ? wPawnCount[f - 1] : 0) + (f < 7 ? wPawnCount[f + 1] : 0);
      var bn = (f > 0 ? bPawnCount[f - 1] : 0) + (f < 7 ? bPawnCount[f + 1] : 0);
      if (wc > 0 && wn === 0) { mg -= w.isolatedMg; eg -= w.isolatedEg; }
      if (bc > 0 && bn === 0) { mg += w.isolatedMg; eg += w.isolatedEg; }
    }

    if (phase > 24) phase = 24;
    var score = ((mg * phase + eg * (24 - phase)) / 24) | 0;
    score += st.turn === WHITE ? w.tempo : -w.tempo;
    return st.turn === WHITE ? score : -score;
  }

  /* ---------------------------------------------------------------------
   * Linear features for tuning: dot(weightsToVector(w), extractFeatures(st))
   * equals the white-perspective evaluation (before the final rounding).
   * ------------------------------------------------------------------- */
  var FEATURE_NAMES = [
    'matP_mg', 'matP_eg', 'matN_mg', 'matN_eg', 'matB_mg', 'matB_eg', 'matR_mg', 'matR_eg',
    'matQ_mg', 'matQ_eg',
    'pstPawnMg', 'pstPawnEg', 'pstKnightMg', 'pstKnightEg', 'pstBishopMg', 'pstBishopEg',
    'pstRookMg', 'pstRookEg', 'pstQueenMg', 'pstQueenEg', 'pstKingMg', 'pstKingEg',
    'passedMg1', 'passedMg2', 'passedMg3', 'passedMg4', 'passedMg5', 'passedMg6',
    'passedEg1', 'passedEg2', 'passedEg3', 'passedEg4', 'passedEg5', 'passedEg6',
    'bishopPairMg', 'bishopPairEg', 'rookOpenMg', 'rookOpenEg', 'rookSemiMg', 'rookSemiEg',
    'doubledMg', 'doubledEg', 'isolatedMg', 'isolatedEg', 'tempo'
  ];
  var FEATURE_COUNT = FEATURE_NAMES.length; // 45

  function extractFeatures(st) {
    var b = st.board, i, sq, p, t, c, s, f, r;
    for (i = 0; i < 8; i++) { wPawnMask[i] = 0; bPawnMask[i] = 0; wPawnCount[i] = 0; bPawnCount[i] = 0; }
    var wBishops = 0, bBishops = 0;
    for (i = 0; i < 64; i++) {
      sq = SQ88[i]; p = b[sq];
      if (!p) continue;
      t = p & 7;
      if (t === PAWN) {
        f = sq & 7; r = sq >> 4;
        if ((p >> 3) === WHITE) { wPawnMask[f] |= 1 << r; wPawnCount[f]++; }
        else { bPawnMask[f] |= 1 << r; bPawnCount[f]++; }
      } else if (t === BISHOP) {
        if ((p >> 3) === WHITE) wBishops++; else bBishops++;
      }
    }

    var mgF = new Float64Array(FEATURE_COUNT), egF = new Float64Array(FEATURE_COUNT);
    var phase = 0;
    for (i = 0; i < 64; i++) {
      sq = SQ88[i]; p = b[sq];
      if (!p) continue;
      t = p & 7; c = p >> 3;
      s = c === WHITE ? 1 : -1;
      phase += PHASE_W[t];

      if (t >= PAWN && t <= QUEEN) mgF[(t - PAWN) * 2] += s;      // material (mg: even, eg: odd)
      egF[(t - PAWN) * 2 + 1] += s;
      mgF[10 + (t - 1) * 2] += s * BASE_PST_88.mg[c][t][sq];       // pst scale (mg)
      egF[10 + (t - 1) * 2 + 1] += s * BASE_PST_88.eg[c][t][sq];   // pst scale (eg)

      if (t === PAWN) {
        f = sq & 7; r = sq >> 4;
        if (c === WHITE) {
          var bm = bPawnMask[f] | (f > 0 ? bPawnMask[f - 1] : 0) | (f < 7 ? bPawnMask[f + 1] : 0);
          if ((bm & ~((1 << (r + 1)) - 1) & 0xff) === 0 && r >= 1 && r <= 6) {
            mgF[22 + r - 1] += 1; egF[28 + r - 1] += 1;
          }
        } else {
          var rr = 7 - r;
          var wm = wPawnMask[f] | (f > 0 ? wPawnMask[f - 1] : 0) | (f < 7 ? wPawnMask[f + 1] : 0);
          if ((wm & ((1 << r) - 1)) === 0 && rr >= 1 && rr <= 6) {
            mgF[22 + rr - 1] -= 1; egF[28 + rr - 1] -= 1;
          }
        }
      } else if (t === ROOK) {
        f = sq & 7;
        var own = c === WHITE ? wPawnMask[f] : bPawnMask[f];
        var opp = c === WHITE ? bPawnMask[f] : wPawnMask[f];
        if (own === 0) {
          if (opp === 0) { mgF[36] += s; egF[37] += s; }
          else { mgF[38] += s; egF[39] += s; }
        }
      }
    }

    if (wBishops >= 2) { mgF[34] += 1; egF[35] += 1; }
    if (bBishops >= 2) { mgF[34] -= 1; egF[35] -= 1; }

    for (f = 0; f < 8; f++) {
      var wc = wPawnCount[f], bc = bPawnCount[f];
      if (wc > 1) { mgF[40] -= (wc - 1); egF[41] -= (wc - 1); }
      if (bc > 1) { mgF[40] += (bc - 1); egF[41] += (bc - 1); }
      var wn = (f > 0 ? wPawnCount[f - 1] : 0) + (f < 7 ? wPawnCount[f + 1] : 0);
      var bn = (f > 0 ? bPawnCount[f - 1] : 0) + (f < 7 ? bPawnCount[f + 1] : 0);
      if (wc > 0 && wn === 0) { mgF[42] -= 1; egF[43] -= 1; }
      if (bc > 0 && bn === 0) { mgF[42] += 1; egF[43] += 1; }
    }

    if (phase > 24) phase = 24;
    var wMg = phase / 24, wEg = (24 - phase) / 24;
    var out = new Float64Array(FEATURE_COUNT);
    for (i = 0; i < 44; i++) out[i] = mgF[i] * wMg + egF[i] * wEg;
    out[44] = st.turn === WHITE ? 1 : -1;
    return out;
  }

  function weightsToVector(w) {
    var x = makeWeights(w);
    return [
      x.matP_mg, x.matP_eg, x.matN_mg, x.matN_eg, x.matB_mg, x.matB_eg, x.matR_mg, x.matR_eg,
      x.matQ_mg, x.matQ_eg,
      x.pstPawnMg, x.pstPawnEg, x.pstKnightMg, x.pstKnightEg, x.pstBishopMg, x.pstBishopEg,
      x.pstRookMg, x.pstRookEg, x.pstQueenMg, x.pstQueenEg, x.pstKingMg, x.pstKingEg,
      x.passedMg[0], x.passedMg[1], x.passedMg[2], x.passedMg[3], x.passedMg[4], x.passedMg[5],
      x.passedEg[0], x.passedEg[1], x.passedEg[2], x.passedEg[3], x.passedEg[4], x.passedEg[5],
      x.bishopPairMg, x.bishopPairEg, x.rookOpenMg, x.rookOpenEg, x.rookSemiMg, x.rookSemiEg,
      x.doubledMg, x.doubledEg, x.isolatedMg, x.isolatedEg, x.tempo
    ];
  }

  function weightsFromVector(vec) {
    if (!vec || vec.length < FEATURE_COUNT) return resetWeights();
    var w = defaultWeights();
    for (var i = 0; i < FEATURE_COUNT; i++) {
      var name = FEATURE_NAMES[i], v = Number(vec[i]);
      if (name.indexOf('passedMg') === 0) w.passedMg[parseInt(name.slice(8), 10) - 1] = v;
      else if (name.indexOf('passedEg') === 0) w.passedEg[parseInt(name.slice(8), 10) - 1] = v;
      else if (hasOwn(w, name)) w[name] = v;
    }
    return setWeights(w);
  }

  /* [{lo, hi}] per parameter, in FEATURE_NAMES order (used by the offline tuner). */
  function weightBounds() {
    var out = new Array(FEATURE_COUNT);
    for (var i = 0; i < FEATURE_COUNT; i++) {
      var name = FEATURE_NAMES[i], b;
      if (name.indexOf('passedMg') === 0) b = SERIES_BOUNDS.passedMg;
      else if (name.indexOf('passedEg') === 0) b = SERIES_BOUNDS.passedEg;
      else b = WEIGHT_BOUNDS[name];
      out[i] = [b[0], b[1]];
    }
    return out;
  }

  /* =====================================================================
   * Transposition table (shared across searches, always-replace, key-checked)
   * ===================================================================== */
  var TT_BITS = 17, TT_SIZE = 1 << TT_BITS, TT_MASK = TT_SIZE - 1;
  var ttKey = new Int32Array(TT_SIZE);
  var ttMove = new Int32Array(TT_SIZE);
  var ttScore = new Int32Array(TT_SIZE);
  var ttDepth = new Int8Array(TT_SIZE);
  var ttFlag = new Uint8Array(TT_SIZE);

  /* =====================================================================
   * Helpers
   * ===================================================================== */
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hasNonPawn(st, color) {
    var b = st.board;
    for (var sq = 0; sq < 128; sq++) {
      if (sq & 0x88) { sq += 7; continue; }
      var p = b[sq];
      if (p && (p >> 3) === color) {
        var t = p & 7;
        if (t !== PAWN && t !== KING) return true;
      }
    }
    return false;
  }

  var now = (typeof performance !== 'undefined' && performance.now)
    ? function () { return performance.now(); }
    : function () { return Date.now(); };

  /* =====================================================================
   * Levels
   * ===================================================================== */
  var LEVELS = {
    rookie: {
      id: 'rookie', label: '초급', timeMs: 200, maxDepth: 2, fullWindowRoot: true,
      noise: 30, blunderChance: 0.22, blunderWindow: 170, useNull: false, useLMR: false, useQ: true
    },
    member: {
      id: 'member', label: '중급', timeMs: 450, maxDepth: 7,
      noise: 16, blunderChance: 0, useNull: true, useLMR: true, useQ: true
    },
    master: {
      id: 'master', label: '고급', timeMs: 1500, maxDepth: 24,
      noise: 0, blunderChance: 0, useNull: true, useLMR: true, useQ: true
    }
  };

  /* =====================================================================
   * think(fen, opts) — blocking search. opts: { level, timeMs, maxDepth, seed }
   * Returns { move, uci, score (white cp), mate (moves, + = engine mates), depth, nodes, timeMs }
   * ===================================================================== */
  function think(fen, opts) {
    opts = opts || {};
    var levelId = opts.level && LEVELS[opts.level] ? opts.level : 'member';
    var cfg = LEVELS[levelId];
    var timeMs = opts.timeMs || cfg.timeMs;
    var maxDepth = Math.min(opts.maxDepth || cfg.maxDepth, 32);
    var rng = mulberry32((opts.seed !== undefined ? opts.seed : (Date.now() ^ 0x51ed270b)) >>> 0);

    var st = C.fromFEN(fen);
    var rootIsWhite = st.turn === WHITE;
    var rootMoves = C.legalMoves(st);
    if (rootMoves.length === 0) {
      return { move: 0, uci: '', score: 0, mate: 0, depth: 0, nodes: 0, timeMs: 0, level: levelId, bookBias: 0 };
    }

    // Every search starts from an empty table: a fixed-depth search is then fully
    // deterministic for a given seed, independent of what was searched before
    // (important for reproducible games and for the offline tuning tool).
    ttFlag.fill(0);

    // Opening repertoire bias: { uci: centipawns } added to root move scores.
    // It never touches mate scores, so a forced mate always beats a "remembered" line.
    var biasByMove = null, biasActive = false;
    if (opts.openingBias && typeof opts.openingBias === 'object') {
      for (var bmi = 0; bmi < rootMoves.length; bmi++) {
        var bUci = C.moveToUCI(rootMoves[bmi]);
        if (!hasOwn(opts.openingBias, bUci)) continue;
        var bVal = Number(opts.openingBias[bUci]);
        if (!isFinite(bVal)) continue;
        bVal = Math.round(bVal);
        if (bVal > 200) bVal = 200; else if (bVal < -200) bVal = -200;
        if (bVal === 0) continue;
        if (!biasByMove) biasByMove = Object.create(null);
        biasByMove[rootMoves[bmi]] = bVal;
        biasActive = true;
      }
    }
    function biasOf(m) { return biasByMove ? (biasByMove[m] || 0) : 0; }
    function deltaFor(score, m) {
      if (!biasByMove || Math.abs(score) > MATE_BOUND) return 0;
      return biasByMove[m] || 0;
    }

    var start = now();
    var deadline = start + timeMs;
    var aborted = false, allowAbort = false, nodes = 0;

    var killers = new Int32Array(128 * 2);
    var history = new Int32Array(128 * 128);
    var VAL = [0, 100, 320, 330, 500, 900, 0];

    function timeUp() {
      return allowAbort && nodes > 0 && now() >= deadline;
    }

    function orderMoves(st2, moves, ply, ttM) {
      var n = moves.length;
      var scores = new Int32Array(n);
      var board = st2.board;
      var k0 = killers[ply * 2], k1 = killers[ply * 2 + 1];
      for (var i = 0; i < n; i++) {
        var m = moves[i];
        if (m === ttM) { scores[i] = 1 << 24; continue; }
        var to = (m >> 7) & 0x7f, from = m & 0x7f, promo = (m >> 14) & 7, flags = m >> 17;
        var victim = (flags === FLAG_EP) ? PAWN : (board[to] & 7);
        if (victim) scores[i] = (1 << 22) + VAL[victim] * 16 - VAL[board[from] & 7];
        else if (promo) scores[i] = (1 << 23) + VAL[promo];
        else if (m === k0) scores[i] = 1 << 21;
        else if (m === k1) scores[i] = 1 << 20;
        else scores[i] = history[from * 128 + to];
      }
      // insertion sort, descending
      for (var a = 1; a < n; a++) {
        var mv = moves[a], sc = scores[a], j = a - 1;
        while (j >= 0 && scores[j] < sc) { moves[j + 1] = moves[j]; scores[j + 1] = scores[j]; j--; }
        moves[j + 1] = mv; scores[j + 1] = sc;
      }
    }

    function quiesce(st2, ply, alpha, beta) {
      if ((++nodes & 2047) === 0 && timeUp()) { aborted = true; return 0; }
      var stand = evaluate(st2);
      if (stand >= beta) return stand;
      if (stand > alpha) alpha = stand;
      if (ply >= 48) return stand;

      var all = C.generateMoves(st2, []);
      var board = st2.board;
      var moves = [], scores = [];
      for (var i = 0; i < all.length; i++) {
        var m = all[i];
        var to = (m >> 7) & 0x7f, from = m & 0x7f, promo = (m >> 14) & 7, flags = m >> 17;
        var victim = (flags === FLAG_EP) ? PAWN : (board[to] & 7);
        if (!victim && !promo) continue;
        moves.push(m);
        scores.push(promo ? (1 << 23) + VAL[promo] : (1 << 22) + VAL[victim] * 16 - VAL[board[from] & 7]);
      }
      for (var a = 1; a < moves.length; a++) {
        var mv = moves[a], sc = scores[a], j = a - 1;
        while (j >= 0 && scores[j] < sc) { moves[j + 1] = moves[j]; scores[j + 1] = scores[j]; j--; }
        moves[j + 1] = mv; scores[j + 1] = sc;
      }

      var us = st2.turn;
      for (var k = 0; k < moves.length; k++) {
        var mk = moves[k];
        var toK = (mk >> 7) & 0x7f, flK = mk >> 17, prK = (mk >> 14) & 7;
        var victimK = (flK === FLAG_EP) ? PAWN : (board[toK] & 7);
        if (!prK && stand + VAL[victimK] + 180 < alpha) continue; // delta pruning
        C.makeMove(st2, mk);
        if (C.isSquareAttacked(st2, st2.kings[us], st2.turn)) { C.unmakeMove(st2); continue; }
        var score = -quiesce(st2, ply + 1, -beta, -alpha);
        C.unmakeMove(st2);
        if (aborted) return 0;
        if (score > alpha) {
          alpha = score;
          if (alpha >= beta) break;
        }
      }
      return alpha;
    }

    function negamax(st2, ply, depth, alpha, beta, canNull) {
      if ((++nodes & 2047) === 0 && timeUp()) { aborted = true; return 0; }
      if (depth <= 0) return cfg.useQ ? quiesce(st2, ply, alpha, beta) : evaluate(st2);

      if (st2.halfmove >= 100 || C.isRepetition(st2)) return 0;

      // mate distance pruning
      if (alpha < -MATE + ply) alpha = -MATE + ply;
      if (beta > MATE - ply - 1) beta = MATE - ply - 1;
      if (alpha >= beta) return alpha;

      var key = st2.hash, idx = (key >>> 0) & TT_MASK, ttM = 0;
      if (ttFlag[idx] !== 0 && ttKey[idx] === key) {
        ttM = ttMove[idx];
        if (ply > 0 && ttDepth[idx] >= depth) {
          var tsc = ttScore[idx];
          if (tsc >= MATE_BOUND) tsc -= ply; else if (tsc <= -MATE_BOUND) tsc += ply;
          var tfl = ttFlag[idx];
          if (tfl === 1) return tsc;
          if (tfl === 2 && tsc >= beta) return tsc;
          if (tfl === 3 && tsc <= alpha) return tsc;
        }
      }

      var us = st2.turn;
      var checked = C.isSquareAttacked(st2, st2.kings[us], us ^ 1);

      // null-move pruning
      if (canNull && cfg.useNull && !checked && depth >= 3 && beta < MATE_BOUND && hasNonPawn(st2, us)) {
        C.makeNullMove(st2);
        var nscore = -negamax(st2, ply + 1, depth - 3, -beta, -beta + 1, false);
        C.unmakeNullMove(st2);
        if (aborted) return 0;
        if (nscore >= beta) return nscore >= MATE_BOUND ? beta : nscore;
      }

      var moves = C.generateMoves(st2, []);
      orderMoves(st2, moves, ply, ttM);

      var best = -INF, bestMove = 0, flag = 3, legal = 0;
      var board = st2.board;

      for (var i = 0; i < moves.length; i++) {
        var m = moves[i];
        var to = (m >> 7) & 0x7f, from = m & 0x7f, promo = (m >> 14) & 7, flags = m >> 17;
        var isTactical = promo !== 0 || flags === FLAG_EP || board[to] !== 0;

        C.makeMove(st2, m);
        if (C.isSquareAttacked(st2, st2.kings[us], st2.turn)) { C.unmakeMove(st2); continue; }
        legal++;
        var nd = depth - 1, score;
        if (legal === 1) {
          score = -negamax(st2, ply + 1, nd, -beta, -alpha, true);
        } else {
          var r = 0;
          if (cfg.useLMR && depth >= 3 && legal > 3 && !isTactical && !checked) r = 1;
          score = -negamax(st2, ply + 1, nd - r, -alpha - 1, -alpha, true);
          if (!aborted && score > alpha && r > 0) score = -negamax(st2, ply + 1, nd, -alpha - 1, -alpha, true);
          if (!aborted && score > alpha && score < beta) score = -negamax(st2, ply + 1, nd, -beta, -alpha, true);
        }
        C.unmakeMove(st2);
        if (aborted) return 0;

        if (score > best) {
          best = score; bestMove = m;
          if (score > alpha) {
            alpha = score; flag = 1;
            if (alpha >= beta) {
              flag = 2;
              if (!isTactical) {
                if (killers[ply * 2] !== m) { killers[ply * 2 + 1] = killers[ply * 2]; killers[ply * 2] = m; }
                history[from * 128 + to] += depth * depth;
                if (history[from * 128 + to] > (1 << 19)) {
                  for (var h = 0; h < history.length; h++) history[h] >>= 1;
                }
              }
              break;
            }
          }
        }
      }

      if (legal === 0) return checked ? -MATE + ply : 0;

      var store = best;
      if (store >= MATE_BOUND) store += ply; else if (store <= -MATE_BOUND) store -= ply;
      ttKey[idx] = key; ttMove[idx] = bestMove; ttScore[idx] = store; ttDepth[idx] = depth; ttFlag[idx] = flag;
      return best;
    }

    /* ---------- Root search ---------- */
    var root = [];
    for (var i = 0; i < rootMoves.length; i++) root.push({ move: rootMoves[i], score: 0, noise: 0 });

    var completedDepth = 0, bestMove = rootMoves[0], bestScore = 0, bookBias = 0;

    if (cfg.fullWindowRoot) {
      // Weak level: exact score for every root move, then a noisy pick.
      allowAbort = true;
      var rookieRank = function (r) { return r.score + deltaFor(r.score, r.move); };
      for (var d = 1; d <= maxDepth; d++) {
        for (var ri = 0; ri < root.length; ri++) {
          var rm = root[ri];
          C.makeMove(st, rm.move);
          rm.score = -negamax(st, 1, d - 1, -INF, INF, true);
          C.unmakeMove(st);
          if (aborted) break;
        }
        if (aborted) break;
        completedDepth = d;
        root.sort(function (x, y) { return rookieRank(y) - rookieRank(x); });
      }
      if (completedDepth === 0) {
        // Extremely unlikely, but fall back to a safe legal move.
        bestMove = rootMoves[0];
      } else {
        var top = rookieRank(root[0]);
        var pool = root.filter(function (r) { return rookieRank(r) >= top - cfg.blunderWindow; });
        if (pool.length > 1 && rng() < cfg.blunderChance) {
          bestMove = pool[Math.floor(rng() * pool.length)].move;
        } else {
          var pickVal = -Infinity;
          for (var pj = 0; pj < root.length; pj++) {
            var val = rookieRank(root[pj]) + (rng() * 2 - 1) * cfg.noise;
            if (val > pickVal) { pickVal = val; bestMove = root[pj].move; }
          }
        }
        for (var pk = 0; pk < root.length; pk++) if (root[pk].move === bestMove) bestScore = root[pk].score;
        bookBias = biasActive ? deltaFor(bestScore, bestMove) : 0;
      }
    } else {
      // Iterative deepening with alpha-beta at the root (PVS style).
      for (var ri2 = 0; ri2 < root.length; ri2++) root[ri2].noise = (rng() * 2 - 1) * cfg.noise;
      for (var d2 = 1; d2 <= maxDepth; d2++) {
        allowAbort = d2 > 1;
        var alpha = -INF, iterScore = -INF, iterBest = 0, iterBestScore = 0, iterBestDelta = 0, iterOk = true;
        var iterRank = -Infinity;
        if (biasActive) {
          root.sort(function (x, y) {
            return (y.score + deltaFor(y.score, y.move) + y.noise) - (x.score + deltaFor(x.score, x.move) + x.noise);
          });
        } else {
          root.sort(function (x, y) { return (y.score + y.noise) - (x.score + x.noise); });
        }
        for (var rj = 0; rj < root.length; rj++) {
          var ent = root[rj], mv = ent.move, sc, raised;
          C.makeMove(st, mv);
          if (biasActive) {
            // Ranked value = score + bias + noise. Probe with the threshold that
            // the current best implies, so a remembered line only gets a full
            // re-search when it can actually out-rank the leader.
            if (rj === 0) {
              sc = -negamax(st, 1, d2 - 1, -INF, INF, true);
              raised = true;
            } else {
              var probe = Math.floor(iterRank - ent.noise - biasOf(mv));
              if (probe > MATE_BOUND) probe = MATE_BOUND;
              if (probe < -INF + 2) probe = -INF + 2;
              sc = -negamax(st, 1, d2 - 1, -probe - 1, -probe, true);
              raised = !aborted && sc > probe;
              if (raised) sc = -negamax(st, 1, d2 - 1, -INF, -probe, true);
            }
          } else if (rj === 0) {
            sc = -negamax(st, 1, d2 - 1, -INF, INF, true);
            raised = true;
          } else {
            sc = -negamax(st, 1, d2 - 1, -alpha - 1, -alpha, true);
            raised = !aborted && sc > alpha;
            if (raised) sc = -negamax(st, 1, d2 - 1, -INF, -alpha, true);
          }
          C.unmakeMove(st);
          if (aborted) { iterOk = false; break; }
          ent.score = sc;
          if (raised) {
            if (biasActive) {
              var dlt = deltaFor(sc, mv);
              // Mate scores are never adjusted by bias or noise.
              var biasedRank = Math.abs(sc) > MATE_BOUND ? sc : sc + dlt + ent.noise;
              if (rj === 0 || biasedRank > iterRank) {
                iterRank = biasedRank; iterBest = mv; iterBestScore = sc; iterBestDelta = dlt;
              }
            } else {
              // Only moves that were searched with a full window may become the pick.
              if (sc > alpha) alpha = sc;
              // Noise never touches mate scores; otherwise it only breaks near-ties.
              var rankScore = Math.abs(sc) > MATE_BOUND ? sc : sc + ent.noise;
              if (rj === 0 || rankScore > iterScore) {
                iterScore = rankScore; iterBest = mv; iterBestScore = sc;
              }
            }
          }
        }
        if (!iterOk) break;
        completedDepth = d2;
        bestMove = iterBest;
        bestScore = iterBestScore;
        bookBias = biasActive ? iterBestDelta : 0;
        if (Math.abs(bestScore) > MATE_BOUND) break;
        if (now() - start > timeMs * 0.55) break;
      }
    }

    var whiteScore = rootIsWhite ? bestScore : -bestScore;
    var mate = 0;
    if (Math.abs(bestScore) > MATE_BOUND) {
      mate = Math.ceil((MATE - Math.abs(bestScore)) / 2);
      if (bestScore < 0) mate = -mate;
    }

    return {
      move: bestMove, uci: C.moveToUCI(bestMove), san: C.moveToSAN(st, bestMove),
      score: whiteScore, mate: mate, depth: completedDepth, nodes: nodes,
      timeMs: Math.round(now() - start), level: levelId, bookBias: bookBias
    };
  }

  return {
    think: think, evaluate: evaluate, LEVELS: LEVELS, MATE: MATE, MATE_BOUND: MATE_BOUND, setNNUE: setNNUE,
    defaultWeights: defaultWeights, getWeights: getWeights, setWeights: setWeights, resetWeights: resetWeights,
    FEATURE_NAMES: FEATURE_NAMES, extractFeatures: extractFeatures,
    weightsToVector: weightsToVector, weightsFromVector: weightsFromVector, weightBounds: weightBounds
  };
});
