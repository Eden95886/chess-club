/*
 * NNUE-style evaluation network checks (opt-in experimental evaluator).
 *   node tests/nnue.test.js
 * The NNUE is NOT loaded by the shipped page (see docs/nnue-report.md); this test
 * checks the adapter (js/nnue.js), the residual experiment's exported weights
 * (training/out-residual/nnue-weights.js) and its parity dump produced by the
 * numpy exporter (training/out-residual/parity.json).
 */
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const C = require(path.join(root, 'js', 'core.js'));
const NNUE = require(path.join(root, 'js', 'nnue.js'));
let AI = require(path.join(root, 'js', 'ai.js'));

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log('ok   ' + name); }
  else { failed++; console.log('FAIL ' + name + (detail !== undefined ? '  → ' + detail : '')); }
}

/* ---------- feature definition (independent arithmetic) ---------- */
check('nnue: unloaded module reports not loaded', NNUE.isLoaded() === false);
check('nnue: feature count is 64*10*64', NNUE.FEATURES_PER_PERSPECTIVE === 40960);

const start = C.initialState();
const idsW = NNUE.featureIds(start, 0);
const idsB = NNUE.featureIds(start, 1);
check('features: startpos has 30 non-king pieces per perspective', idsW.length === 30 && idsB.length === 30, idsW.length + '/' + idsB.length);
check('features: startpos ids are unique and in range', new Set(idsW).size === 30 && idsW.every((i) => i >= 0 && i < 40960));
// white king e1 -> 4, white rook a1 -> code 3 (white), square 0: 4*640 + 3*64 + 0
check('features: white perspective pairs e1 with Ra1 (2752)', idsW.indexOf(2752) >= 0);
// white king e1 -> 4, white pawn e2 -> code 0, square 12: 4*640 + 0 + 12
check('features: white perspective pairs e1 with Pe2 (2572)', idsW.indexOf(2560 + 12) >= 0);
// black king e8 -> 60, black rook a8 -> code 8 (black rook), square 56: 60*640 + 8*64 + 56
check('features: black perspective pairs e8 with ra8 (38968)', idsB.indexOf(38968) >= 0);
// white pawn e4: after 1.e4 the white perspective still has 30 features
{ const st = C.initialState(); const m = C.legalMoves(st).find((x) => C.moveToUCI(x) === 'e2e4'); C.makeMove(st, m);
  const f = NNUE.featureIds(st, 0); check('features: 1.e4 keeps 30 active features, adds pawn on e4', f.length === 30 && f.indexOf(2560 + 28) >= 0); }
// kings only: no features
{ const st = C.fromFEN('4k3/8/8/8/8/8/8/4K3 w - - 0 1'); check('features: king-only position has zero features', NNUE.featureIds(st, 0).length === 0 && NNUE.featureIds(st, 1).length === 0); }

/* ---------- weights + parity with the numpy exporter ---------- */
const weightsPath = path.join(root, 'training', 'out-residual', 'nnue-weights.js');
check('weights: training/out-residual/nnue-weights.js exists', fs.existsSync(weightsPath));
if (!fs.existsSync(weightsPath)) { console.log(`\n${passed} passed, ${failed} failed`); process.exit(1); }
require(weightsPath);
const W = globalThis.ChessNNUEWeights;
check('weights: defines ChessNNUEWeights v1', !!W && W.v === 1 && W.featureCount === 40960, W && W.v);
check('weights: load() accepts the trained set', NNUE.load(W) === true && NNUE.isLoaded() === true);
const info = NNUE.info();
check('weights: layer shapes', info.hidden >= 8 && info.hidden1 >= 8 && info.hidden2 >= 8, JSON.stringify({ h: info.hidden, h1: info.hidden1, h2: info.hidden2 }));
// Effective evaluation: a residual model adds its output to the handcrafted eval.
AI.setNNUE(NNUE);
const residual = typeof NNUE.isResidual === 'function' && NNUE.isResidual();
function modelEval(st) { return residual ? AI.evaluate(st) : NNUE.evaluate(st); }

const parityPath = path.join(root, 'training', 'out-residual', 'parity.json');
check('parity: training/out-residual/parity.json exists', fs.existsSync(parityPath));
if (fs.existsSync(parityPath)) {
  const parity = JSON.parse(fs.readFileSync(parityPath, 'utf8'));
  check('parity: matches installed weights (same best epoch / val loss)',
    W.meta && parity.model && W.meta.bestEpoch === parity.model.bestEpoch && W.meta.valLogLoss === parity.model.valLogLoss,
    JSON.stringify({ w: W.meta && W.meta.bestEpoch, p: parity.model && parity.model.bestEpoch }));
  let worst = 0;
  for (const pos of parity.positions) {
    const st = C.fromFEN(pos.fen);
    const got = modelEval(st);
    const diff = Math.abs(got - pos.cp);
    if (diff > worst) worst = diff;
    check('parity: ' + pos.fen.split(' ')[0].slice(0, 18) + '… ' + pos.fen.split(' ')[1] + ' (' + got.toFixed(1) + ' vs ' + pos.cp + ')', diff <= 2.0, 'diff ' + diff.toFixed(2) + 'cp');
  }
  check('parity: worst difference ≤ 2 cp', worst <= 2.0, worst);
}

/* ---------- evaluation sanity ---------- */
const e0 = modelEval(start);
check('eval: startpos is finite and small', Number.isFinite(e0) && Math.abs(e0) < 150, e0);
{ const st = C.fromFEN('6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1'); const e = modelEval(st); check('eval: extra rook for white is positive for white to move', e > 100, e); }
{ const st = C.fromFEN('6k1/5ppp/8/8/8/8/5PPP/4R1K1 b - - 0 1'); const e = modelEval(st); check('eval: same position with black to move is negative (side-to-move POV)', e < -100, e); }
{ const p1 = C.fromFEN('4k3/8/8/8/8/8/8/3QK3 w - - 0 1'); const p2 = C.fromFEN('4k3/8/8/8/8/8/8/4K3 w - - 0 1');
  check('eval: an extra queen is worth at least 200cp', modelEval(p1) - modelEval(p2) > 200, modelEval(p1) - modelEval(p2)); }

/* ---------- engine integration ---------- */
{ const st = C.initialState(); AI.setNNUE(null); const base = AI.evaluate(st); AI.setNNUE(NNUE);
  const expect = residual ? ((base + (NNUE.evaluate(st) | 0)) | 0) : (NNUE.evaluate(st) | 0);
  check('engine: ai.evaluate delegates to NNUE when attached' + (residual ? ' (residual on handcrafted eval)' : ''), AI.evaluate(st) === expect, AI.evaluate(st) + ' vs ' + expect); }
{ const st = C.fromFEN('6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1');
  const r = AI.think(C.toFEN(st), { level: 'master', timeMs: 1e9, maxDepth: 3, seed: 11 });
  check('engine: finds mate in 1 with NNUE attached', r.uci === 'e1e8' && r.mate === 1, r.uci + ' mate ' + r.mate); }
{ const st = C.fromFEN('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  const r = AI.think(C.toFEN(st), { level: 'member', timeMs: 1e9, maxDepth: 4, seed: 7 });
  const legal = C.legalMoves(st).map(C.moveToUCI);
  check('engine: member-level search returns a legal move with NNUE', legal.indexOf(r.uci) >= 0 && r.depth >= 1, r.uci + ' depth ' + r.depth); }
AI.setNNUE(null);
{ const st = C.initialState(); const legacy = require(path.join(root, 'js', 'ai.js'));
  check('engine: setNNUE(null) restores the handcrafted evaluation', legacy.evaluate(st) === AI.evaluate(st) && !Number.isNaN(AI.evaluate(st))); }

// Browser-style auto attach: a fresh ai.js picks up globalThis.ChessNNUE if it is loaded.
{
  const aiPath = require.resolve(path.join(root, 'js', 'ai.js'));
  globalThis.ChessNNUE = NNUE;
  delete require.cache[aiPath];
  const AI2 = require(aiPath);
  const st = C.fromFEN('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1');
  const base = AI.evaluate(st); // AI has NNUE detached here -> handcrafted value
  const expect = residual ? ((base + (NNUE.evaluate(st) | 0)) | 0) : (NNUE.evaluate(st) | 0);
  check('engine: fresh ai.js auto-attaches a loaded global ChessNNUE', AI2.evaluate(st) === expect, AI2.evaluate(st) + ' vs ' + expect);
  delete globalThis.ChessNNUE;
  delete require.cache[aiPath];
  AI = require(aiPath);
}

/* ---------- speed sanity (loose) ---------- */
{
  const N = 5000; const t0 = Date.now();
  const st = C.fromFEN('r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N1PN2/PP2BPPP/R1BQ1RK1 w - - 0 8');
  let acc = 0;
  for (let i = 0; i < N; i++) acc += NNUE.evaluate(st);
  const ms = Date.now() - t0;
  check('perf: 5000 NNUE evaluations under 2s', ms < 2000, ms + 'ms (' + (ms * 1000 / N).toFixed(1) + 'µs/eval)');
  check('perf: accumulator is stable', Number.isFinite(acc));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
