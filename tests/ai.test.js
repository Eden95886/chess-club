/* Engine sanity: tactics, speed and self-play. */
'use strict';
const C = require('../js/core.js');
const AI = require('../js/ai.js');

let failed = 0;
function check(name, cond, detail) {
  if (cond) console.log('ok   ' + name + (detail ? ' — ' + detail : ''));
  else { failed++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')); }
}

// --- Mate in 1 (white) ---
{
  const fen = '6k1/5ppp/8/8/8/8/8/R6K w - - 0 1';
  const r = AI.think(fen, { level: 'master', timeMs: 500 });
  check('mate in 1 (white)', r.uci === 'a1a8' && r.mate === 1, JSON.stringify({ uci: r.uci, san: r.san, mate: r.mate, depth: r.depth, ms: r.timeMs }));
}

// --- Mate in 1 (black) ---
{
  const fen = 'r6k/8/8/8/8/8/5PPP/6K1 b - - 0 1';
  const r = AI.think(fen, { level: 'member', timeMs: 500 });
  check('mate in 1 (black)', r.uci === 'a8a1' && r.mate === -1 ? false : (r.uci === 'a8a1' && r.mate === 1), JSON.stringify({ uci: r.uci, san: r.san, mate: r.mate }));
}

// --- Scholar's mate ---
{
  const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5Q2/PPPP1PPP/RNB1K1NR w KQkq - 4 4';
  const r = AI.think(fen, { level: 'master', timeMs: 800 });
  check('scholar\'s mate', r.uci === 'f3f7' && r.mate > 0, JSON.stringify({ uci: r.uci, san: r.san, mate: r.mate, score: r.score, depth: r.depth }));
}

// --- Takes the hanging queen ---
{
  const fen = '4k3/8/8/8/8/4q3/4R3/4K3 w - - 0 1';
  const r = AI.think(fen, { level: 'member', timeMs: 400 });
  check('captures hanging queen', r.uci === 'e2e3', JSON.stringify({ uci: r.uci, san: r.san, score: r.score, depth: r.depth }));
}

// --- Check evasion: the only legal move is Kxe2 ---
{
  const fen = '4k3/8/8/8/8/8/4r3/4K3 w - - 0 1';
  const legal = C.legalMoves(C.fromFEN(fen)).map(C.moveToUCI);
  check('check evasion position has three legal moves', legal.length === 3 && legal.includes('e1e2'), legal.join(' '));
  const r = AI.think(fen, { level: 'member', timeMs: 300 });
  check('engine captures the checking rook', r.uci === 'e1e2', JSON.stringify({ uci: r.uci, san: r.san }));
}

// --- Mate in 1 must be found on every seed (regression: root noise vs mate scores) ---
{
  const fen = 'r6k/8/8/8/8/8/5PPP/6K1 b - - 0 1';
  let bad = 0;
  for (let s = 1; s <= 200; s++) {
    const r = AI.think(fen, { level: 'member', timeMs: 500, seed: s * 7919 });
    if (r.uci !== 'a8a1') bad++;
  }
  check('mate in 1 found on 200 random seeds', bad === 0, `misses: ${bad}`);
}

// --- Stalemate yields no move ---
{
  const fen = '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1';
  const r = AI.think(fen, { level: 'member' });
  check('stalemate returns no move', r.move === 0, JSON.stringify(r));
}

// --- Rookie level returns legal moves and is quick ---
{
  const fen = C.START_FEN;
  const t0 = Date.now();
  const r = AI.think(fen, { level: 'rookie', seed: 12345 });
  const legal = C.legalMoves(C.fromFEN(fen)).map(C.moveToUCI);
  check('rookie opening is legal and fast', r.move !== 0 && legal.includes(r.uci) && Date.now() - t0 < 800, JSON.stringify({ uci: r.uci, ms: Date.now() - t0, depth: r.depth, nodes: r.nodes }));
}

// --- Self-play sanity at mixed levels ---
{
  const levels = ['rookie', 'member', 'member', 'rookie'];
  const st = C.initialState();
  let plies = 0, bad = null;
  const t0 = Date.now();
  for (let i = 0; i < 28; i++) {
    const legal = C.legalMoves(st);
    if (!legal.length) break;
    const fen = C.toFEN(st);
    const r = AI.think(fen, { level: levels[i % levels.length], timeMs: 120, maxDepth: 5, seed: 1000 + i });
    if (!r.move) { bad = 'no move at ply ' + i; break; }
    if (!C.makeMoveIfLegal(st, r.move)) { bad = 'illegal move ' + r.uci + ' at ply ' + i; break; }
    // check invariants
    if (C.toFEN(C.fromFEN(C.toFEN(st))) !== C.toFEN(st)) { bad = 'fen roundtrip mismatch'; break; }
    plies++;
  }
  check('self-play 28 plies without illegal moves', bad === null && plies === 28, bad || `${plies} plies in ${Date.now() - t0} ms, final ${C.toFEN(st)}`);
}

// --- Unmake integrity across a search ---
{
  const st = C.fromFEN('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1');
  const fen = C.toFEN(st), hash = st.hash;
  AI.think(fen, { level: 'member', timeMs: 200 });
  check('search leaves the state untouched', st.ply === 0 && C.toFEN(st) === fen && st.hash === hash);
}

// --- Depth/speed report at master level ---
{
  const fen = 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
  const r = AI.think(fen, { level: 'master', timeMs: 1200 });
  check('master searches in time', r.timeMs < 1800 && r.depth >= 4, JSON.stringify({ uci: r.uci, san: r.san, depth: r.depth, nodes: r.nodes, ms: r.timeMs, score: r.score }));
}

// --- Evaluation weights: defaults match the original eval, features are exact, setters clamp ---
{
  const def = AI.defaultWeights();
  const vec = AI.weightsToVector(def);
  check('weight set exposes 45 named parameters', vec.length === 45 && AI.FEATURE_NAMES.length === 45 && AI.FEATURE_NAMES[0] === 'matP_mg' && AI.FEATURE_NAMES[44] === 'tempo', `${vec.length} params`);
  const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
  const fens = [
    C.START_FEN,
    'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4',
    '4k3/P7/8/8/8/8/8/4K3 w - - 0 1',
    'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
    '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1',
    'rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
    '4k3/8/8/8/8/8/4q3/4K3 w - - 0 1'
  ];
  let maxDiff = 0;
  for (const f of fens) {
    const st = C.fromFEN(f);
    const white = (st.turn === 0 ? 1 : -1) * AI.evaluate(st);
    maxDiff = Math.max(maxDiff, Math.abs(white - dot(vec, AI.extractFeatures(st))));
  }
  check('default weights + extracted features reproduce evaluate() from white\'s view', maxDiff <= 1, `max diff ${maxDiff.toFixed(3)} cp`);

  const custom = Object.assign({}, def, { matN_mg: 380, pstPawnEg: 1.25, bishopPairMg: 48, tempo: 9, isolatedEg: 16, rookOpenEg: 13, passedMg: [4, 9, 22, 40, 70, 120] });
  const applied = AI.setWeights(custom);
  const cvec = AI.weightsToVector(applied);
  let customDiff = 0;
  for (const f of fens) {
    const st = C.fromFEN(f);
    const white = (st.turn === 0 ? 1 : -1) * AI.evaluate(st);
    customDiff = Math.max(customDiff, Math.abs(white - dot(cvec, AI.extractFeatures(st))));
  }
  check('changed weights flow through evaluate(), features and weightsToVector()', applied.matN_mg === 380 && applied.pstPawnEg === 1.25 && customDiff <= 1.2, `max diff ${customDiff.toFixed(3)} cp`);

  const clamped = AI.setWeights({ matN_mg: 99999, matB_mg: -50, pstPawnMg: -5, passedEg: [999, -5], tempo: 'nope' });
  check('setWeights clamps to bounds and falls back to defaults for junk',
    clamped.matN_mg === 450 && clamped.matB_mg === 220 && clamped.pstPawnMg === 0.4 && clamped.passedEg[0] === 250 && clamped.passedEg[1] === 0 && clamped.tempo === 6 && clamped.matR_mg === 500,
    JSON.stringify({ matN_mg: clamped.matN_mg, matB_mg: clamped.matB_mg, pstPawnMg: clamped.pstPawnMg, tempo: clamped.tempo }));

  const round = AI.weightsFromVector(cvec);
  check('weightsFromVector(weightsToVector(w)) round-trips', JSON.stringify(round) === JSON.stringify(applied));
  AI.resetWeights();
  const restored = AI.getWeights();
  check('resetWeights restores the defaults exactly', JSON.stringify(restored) === JSON.stringify(def));
}

// --- Opening repertoire bias ---
{
  const opts = { level: 'member', timeMs: 60000, maxDepth: 4, seed: 7 };
  const base = AI.think(C.START_FEN, opts);
  check('fixed-depth base search is deterministic and reports no bias', base.uci === 'g1f3' && base.bookBias === 0, JSON.stringify({ uci: base.uci, score: base.score, depth: base.depth }));

  const played = AI.think(C.START_FEN, Object.assign({}, opts, { openingBias: { e2e4: 40 } }));
  check('a positive bias lifts a slightly worse opening move to the pick', played.uci === 'e2e4' && played.bookBias === 40 && played.depth === base.depth, JSON.stringify({ uci: played.uci, score: played.score, bookBias: played.bookBias }));

  const dropped = AI.think(C.START_FEN, Object.assign({}, opts, { openingBias: { g1f3: -100 } }));
  check('a negative bias keeps the engine away from a remembered line', dropped.uci !== 'g1f3' && dropped.bookBias === 0, JSON.stringify({ uci: dropped.uci, score: dropped.score, bookBias: dropped.bookBias }));

  const capped = AI.think(C.START_FEN, Object.assign({}, opts, { openingBias: { e2e4: 999 } }));
  const junk = AI.think(C.START_FEN, Object.assign({}, opts, { openingBias: { e2e5: 500, d2d4: 'x', a2a3: null } }));
  check('bias is clamped to ±200 and unknown or non-numeric entries are ignored', capped.uci === 'e2e4' && capped.bookBias === 200 && junk.uci === base.uci && junk.bookBias === 0, JSON.stringify({ capped: capped.bookBias, junk: junk.uci }));

  const rookBase = AI.think(C.START_FEN, { level: 'rookie', seed: 3 });
  const rookBiased = AI.think(C.START_FEN, { level: 'rookie', seed: 3, openingBias: { a2a3: 200 } });
  check('rookie level also follows the bias and reports what it used', rookBase.uci === 'e2e4' && rookBase.bookBias === 0 && rookBiased.uci === 'a2a3' && rookBiased.bookBias === 200, JSON.stringify({ base: rookBase.uci, biased: rookBiased.uci, bookBias: rookBiased.bookBias }));

  // A forced mate must never be traded for a "remembered" line, at any level.
  const mateFen = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1';
  let mateOk = true; const details = [];
  for (const level of ['rookie', 'member', 'master']) {
    for (let s = 1; s <= 12; s++) {
      const r = AI.think(mateFen, { level, timeMs: 400, maxDepth: 5, seed: s, openingBias: { a1a8: -200, a1b1: 200, a1c1: 200, a1d1: 200 } });
      if (r.uci !== 'a1a8' || r.mate !== 1 || r.bookBias !== 0) { mateOk = false; details.push(`${level}#${s}:${r.uci}/${r.bookBias}`); }
    }
  }
  check('bias never overrides a forced mate (all levels, 12 seeds)', mateOk, details.slice(0, 4).join(' ') || 'a1a8 Ra8# every time');
}

console.log(failed ? `\n${failed} FAILED` : '\nall engine checks passed');
process.exit(failed ? 1 : 0);
