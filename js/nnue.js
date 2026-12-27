/*
 * 체스 클럽 — NNUE-style evaluation network.
 *
 * Features ("HalfKP", both colours, one perspective per king):
 *   feature(perspective p, piece, square) =
 *       kingSquare64(p) * 640 + pieceCode * 64 + square64      (64 * 10 * 64 = 40,960)
 *   where pieceCode = colour * 5 + (type - 1) for pawn..queen (kings excluded).
 * Each perspective adds the embedding rows of its active features (at most 30).
 * The two accumulators are concatenated with the SIDE TO MOVE first, then run
 * through a small clipped-ReLU MLP. Output: centipawns from the side to move's
 * point of view, i.e. exactly what ai.js evaluate() returns. Training:
 * training/train_nnue.py -> js/nnue-weights.js (int16 embeddings + float32 MLP).
 *
 * Classic script, UMD: window.ChessNNUE / require('./nnue.js').
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.ChessNNUE = api;
    if (root.ChessNNUEWeights && typeof root.ChessNNUEWeights === 'object') api.load(root.ChessNNUEWeights);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var FEATURES = 64 * 10 * 64; // 40,960 per perspective
  var MAX_ACTIVE = 30;         // at most 30 non-king pieces per perspective

  var loaded = false;
  var H = 0, M1 = 0, M2 = 0;
  var embW = null, embB = null, embScale = 0;
  var W1 = null, B1 = null, W2 = null, B2 = null, W3 = null, B3 = 0;
  var meta = null;
  var residual = false;   /* true: evaluate() is a correction added to the handcrafted eval */

  // Scratch buffers (evaluate() is synchronous and never re-entered).
  var accW = null, accB = null, x = null, hid1 = null, hid2 = null;

  var SQ88 = new Int16Array(64);
  for (var i = 0; i < 64; i++) SQ88[i] = ((i >> 3) << 4) | (i & 7);

  function to64(sq) { return ((sq >> 4) << 3) | (sq & 7); }

  function decode(b64, Type) {
    var bytes;
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
      bytes = new Uint8Array(Buffer.from(String(b64), 'base64'));
    } else {
      var bin = atob(String(b64));
      bytes = new Uint8Array(bin.length);
      for (var k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
    }
    // Copy into a fresh, aligned buffer so typed-array views are always safe.
    var copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    return new Type(copy.buffer, 0, Math.floor(bytes.length / Type.BYTES_PER_ELEMENT));
  }

  /* Active HalfKP feature ids for one perspective (0 = white king, 1 = black king). */
  function featureIds(st, persp) {
    var base = to64(st.kings[persp]) * 640;
    var b = st.board, out = [];
    for (var k = 0; k < 64; k++) {
      var p = b[SQ88[k]];
      if (!p) continue;
      var t = p & 7;
      if (t === 6) continue; // kings only pick the bucket
      var code = (p >> 3) * 5 + (t - 1);
      out.push(base + code * 64 + k);
    }
    return out;
  }

  function load(w) {
    if (!w || typeof w !== 'object') return false;
    var h = w.hidden | 0, m1 = w.hidden1 | 0, m2 = w.hidden2 | 0;
    if ((w.featureCount | 0) !== FEATURES) throw new Error('nnue: featureCount mismatch');
    if (h < 1 || m1 < 1 || m2 < 1) throw new Error('nnue: bad layer sizes');
    var eW = decode(w.embWhite, Int16Array);
    var eB = decode(w.embBlack, Int16Array);
    var w1 = decode(w.w1, Float32Array);
    var b1 = decode(w.b1, Float32Array);
    var w2 = decode(w.w2, Float32Array);
    var b2 = decode(w.b2, Float32Array);
    var w3 = decode(w.w3, Float32Array);
    var b3 = decode(w.b3, Float32Array);
    if (eW.length !== FEATURES * h || eB.length !== FEATURES * h) throw new Error('nnue: embedding size mismatch');
    if (w1.length !== m1 * 2 * h || b1.length !== m1) throw new Error('nnue: layer 1 size mismatch');
    if (w2.length !== m2 * m1 || b2.length !== m2) throw new Error('nnue: layer 2 size mismatch');
    if (w3.length !== m2 || b3.length !== 1) throw new Error('nnue: output layer size mismatch');

    embW = eW; embB = eB; embScale = +w.embScale || 0;
    W1 = w1; B1 = b1; W2 = w2; B2 = b2; W3 = w3; B3 = b3[0];
    H = h; M1 = m1; M2 = m2;
    accW = new Int32Array(h); accB = new Int32Array(h);
    x = new Float32Array(2 * h); hid1 = new Float32Array(m1); hid2 = new Float32Array(m2);
    meta = w.meta || null;
    residual = !!w.residual;
    loaded = true;
    return true;
  }

  function unload() {
    loaded = false; embW = null; embB = null; W1 = W2 = W3 = B1 = B2 = null; residual = false;
  }

  /* Side-to-move centipawns. */
  function evaluate(st) {
    if (!loaded) return 0;
    var h = H, dim = 2 * h, j, k, m, sq, p, t, row, off, s;
    var b = st.board;
    var baseW = to64(st.kings[0]) * 640, baseB = to64(st.kings[1]) * 640;
    for (j = 0; j < h; j++) { accW[j] = 0; accB[j] = 0; }
    for (k = 0; k < 64; k++) {
      sq = SQ88[k]; p = b[sq];
      if (!p) continue;
      t = p & 7;
      if (t === 6) continue;
      var code = (p >> 3) * 5 + (t - 1);
      row = (baseW + code * 64 + k) * h;
      for (j = 0; j < h; j++) accW[j] += embW[row + j];
      row = (baseB + code * 64 + k) * h;
      for (j = 0; j < h; j++) accB[j] += embB[row + j];
    }
    // Side to move comes first so the network output is from its point of view.
    var a0 = st.turn === 0 ? accW : accB;
    var a1 = st.turn === 0 ? accB : accW;
    for (j = 0; j < h; j++) { x[j] = a0[j] * embScale; x[h + j] = a1[j] * embScale; }

    for (m = 0; m < M1; m++) {
      s = B1[m]; off = m * dim;
      for (j = 0; j < dim; j++) s += W1[off + j] * x[j];
      hid1[m] = s > 0 ? (s < 1 ? s : 1) : 0;
    }
    for (m = 0; m < M2; m++) {
      s = B2[m]; off = m * M1;
      for (j = 0; j < M1; j++) s += W2[off + j] * hid1[j];
      hid2[m] = s > 0 ? (s < 1 ? s : 1) : 0;
    }
    var out = B3;
    for (m = 0; m < M2; m++) out += W3[m] * hid2[m];
    return out;
  }

  function isLoaded() { return loaded; }
  function isResidual() { return loaded && residual; }
  function info() { return { loaded: loaded, hidden: H, hidden1: M1, hidden2: M2, featureCount: FEATURES, residual: residual, meta: meta }; }

  return {
    FEATURES_PER_PERSPECTIVE: FEATURES, MAX_ACTIVE: MAX_ACTIVE,
    featureIds: featureIds, load: load, unload: unload, isLoaded: isLoaded, isResidual: isResidual, info: info, evaluate: evaluate
  };
});
