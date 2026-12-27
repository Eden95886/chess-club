/*
 * Self-play worker for tools/tune.mjs (worker_threads).
 * Every worker owns its own copy of core.js / ai.js, so searches run in parallel.
 * The pure functions below are exported for tests/tuning.test.js as well.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const C = require(path.join(here, '..', 'js', 'core.js'));
const AI = require(path.join(here, '..', 'js', 'ai.js'));

export const FEATURE_COUNT = AI.FEATURE_NAMES.length;
export const FIXED_LEVEL = 'master'; // no root noise, no blunders: fixed depth => deterministic

function keyOf(st) {
  return C.toFEN(st).split(' ').slice(0, 4).join(' ');
}

export function generateOpenings(count, seed) {
  let a = seed >>> 0;
  const rng = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [];
  for (let k = 0; k < count; k++) {
    const st = C.initialState();
    const plies = 2 + Math.floor(rng() * 3); // 2..4 plies
    const ucis = [];
    for (let p = 0; p < plies; p++) {
      const legal = C.legalMoves(st);
      const calm = legal.filter((m) => {
        const t = st.board[C.moveFrom(m)] & 7;
        return t === C.PAWN || t === C.KNIGHT;
      });
      const pool = calm.length ? calm : legal;
      const mv = pool[Math.floor(rng() * pool.length)];
      ucis.push(C.moveToUCI(mv));
      C.makeMove(st, mv);
    }
    out.push({ id: k, openingUci: ucis, openingFen: C.toFEN(st) });
  }
  return out;
}

function terminalResult(st) {
  const legal = C.legalMoves(st);
  if (legal.length === 0) {
    if (C.inCheck(st)) return { result: st.turn === C.WHITE ? 0 : 1, reason: 'checkmate' };
    return { result: 0.5, reason: 'stalemate' };
  }
  if (st.halfmove >= 100) return { result: 0.5, reason: 'fifty' };
  if (C.insufficientMaterial(st)) return { result: 0.5, reason: 'material' };
  return null;
}

function adjudicate(st, adjCp, evalWeights) {
  AI.setWeights(evalWeights);
  const e = AI.evaluate(st);
  const whiteEval = st.turn === C.WHITE ? e : -e;
  const result = whiteEval >= adjCp ? 1 : (whiteEval <= -adjCp ? 0 : 0.5);
  return { result, reason: 'adjudicated' };
}

/*
 * One self-play game with the same weight set on both sides, collecting
 * (features, game result) samples from quiet positions for Texel fitting.
 * spec: { id, openingFen, seed }
 */
export function playSelfPlayGame(spec, opts) {
  const depth = opts.depth ?? 3;
  const maxPlies = opts.maxPlies ?? 120;
  const adjCp = opts.adjCp ?? 150;
  const minSamplePly = opts.minSamplePly ?? 6;
  const sampleEvery = opts.sampleEvery ?? 1;
  const weights = opts.weights;

  AI.setWeights(weights);
  const st = C.fromFEN(spec.openingFen);
  const counts = {};
  counts[keyOf(st)] = 1;
  const ucis = [];
  const feats = [];
  let lastWasTactical = false;
  let end = null;

  for (let i = 0; i < maxPlies; i++) {
    end = terminalResult(st);
    if (end) break;
    if (i >= minSamplePly && !C.inCheck(st) && !lastWasTactical && (i - minSamplePly) % sampleEvery === 0) {
      feats.push(AI.extractFeatures(st));
    }
    const r = AI.think(C.toFEN(st), { level: FIXED_LEVEL, timeMs: 1e9, maxDepth: depth, seed: ((spec.seed ?? 1) + i * 7919) >>> 0 });
    if (!r.move) { end = { result: 0.5, reason: 'nomove' }; break; }
    C.makeMove(st, r.move);
    const captured = st.uCaptured[st.ply - 1] !== 0;
    lastWasTactical = captured || C.movePromo(r.move) !== 0;
    ucis.push(r.uci);
    const k = keyOf(st);
    counts[k] = (counts[k] || 0) + 1;
    if (counts[k] >= 3) { end = { result: 0.5, reason: 'repetition' }; break; }
    if (i + 1 >= maxPlies) end = adjudicate(st, adjCp, weights);
  }
  if (!end) end = adjudicate(st, adjCp, weights);

  const n = feats.length;
  const flat = new Float32Array(n * FEATURE_COUNT);
  const ys = new Float32Array(n);
  for (let s = 0; s < n; s++) {
    flat.set(feats[s], s * FEATURE_COUNT);
    ys[s] = end.result;
  }
  return {
    id: spec.id, openingFen: spec.openingFen, result: end.result, reason: end.reason,
    plies: ucis.length, moves: ucis, sampleCount: n, feats: flat, ys
  };
}

/*
 * One game where candidate weights (opts.weightsA) play the colour in
 * spec.candidateColor against baseline weights (opts.weightsB).
 * Returns the candidate's score: win 1, draw 0.5, loss 0.
 */
export function playMatchGame(spec, opts) {
  const depth = opts.depth ?? 3;
  const maxPlies = opts.maxPlies ?? 120;
  const adjCp = opts.adjCp ?? 150;
  const cand = spec.candidateColor === 'b' ? 'b' : 'w';

  const st = C.fromFEN(spec.openingFen);
  const counts = {};
  counts[keyOf(st)] = 1;
  const ucis = [];
  let active = null;
  let lastWasTactical = false;
  let end = null;

  for (let i = 0; i < maxPlies; i++) {
    end = terminalResult(st);
    if (end) break;
    const color = st.turn === C.WHITE ? 'w' : 'b';
    const wset = color === cand ? opts.weightsA : opts.weightsB;
    if (wset !== active) { AI.setWeights(wset); active = wset; }
    const r = AI.think(C.toFEN(st), { level: FIXED_LEVEL, timeMs: 1e9, maxDepth: depth, seed: ((spec.seed ?? 1) + i * 7919) >>> 0 });
    if (!r.move) { end = { result: 0.5, reason: 'nomove' }; break; }
    C.makeMove(st, r.move);
    lastWasTactical = st.uCaptured[st.ply - 1] !== 0 || C.movePromo(r.move) !== 0;
    ucis.push(r.uci);
    const k = keyOf(st);
    counts[k] = (counts[k] || 0) + 1;
    if (counts[k] >= 3) { end = { result: 0.5, reason: 'repetition' }; break; }
    if (i + 1 >= maxPlies) end = adjudicate(st, adjCp, opts.weightsB || opts.weightsA);
  }
  if (!end) end = adjudicate(st, adjCp, opts.weightsB || opts.weightsA);

  const score = cand === 'w' ? end.result : 1 - end.result;
  return { id: spec.id, candidateColor: cand, result: end.result, score, reason: end.reason, plies: ucis.length, moves: ucis };
}

/* ---------- worker message loop ---------- */
if (parentPort) {
  parentPort.on('message', (msg) => {
    if (!msg || !msg.type) return;
    try {
      let results, transfer = [];
      if (msg.type === 'selfplay') {
        results = msg.tasks.map((t) => playSelfPlayGame(t, msg.opts));
        for (const r of results) transfer.push(r.feats.buffer, r.ys.buffer);
      } else if (msg.type === 'match') {
        results = msg.tasks.map((t) => playMatchGame(t, msg.opts));
      } else {
        throw new Error('unknown job type ' + msg.type);
      }
      parentPort.postMessage({ jobId: msg.jobId, results }, transfer);
    } catch (err) {
      parentPort.postMessage({ jobId: msg.jobId, error: String((err && err.stack) || err) });
    }
  });
}
