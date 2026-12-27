/*
 * Match worker for training/bench.mjs (worker_threads).
 * Candidate = engine with the NNUE evaluator attached (js/nnue.js + model);
 * baseline = engine with the handcrafted evaluation. Both search with the
 * same fixed-depth master settings (no root noise) so only the evaluation differs.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const C = require(path.join(here, '..', 'js', 'core.js'));
const AI = require(path.join(here, '..', 'js', 'ai.js'));
const NNUE = require(path.join(here, '..', 'js', 'nnue.js'));

if (workerData && workerData.modelPath) {
  NNUE.load(JSON.parse(fs.readFileSync(workerData.modelPath, 'utf8')));
}

function keyOf(st) { return C.toFEN(st).split(' ').slice(0, 4).join(' '); }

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

function adjudicateClassic(st, adjCp) {
  AI.setNNUE(null);
  const e = AI.evaluate(st);
  const whiteEval = st.turn === C.WHITE ? e : -e;
  const result = whiteEval >= adjCp ? 1 : (whiteEval <= -adjCp ? 0 : 0.5);
  return { result, reason: 'adjudicated' };
}

export function playBenchGame(spec, opts) {
  if (!NNUE.isLoaded()) throw new Error('bench worker: nnue model not loaded');
  const depth = opts.depth ?? 4;
  const maxPlies = opts.maxPlies ?? 120;
  const adjCp = opts.adjCp ?? 150;
  const cand = spec.candidateColor === 'b' ? 'b' : 'w';

  const st = C.fromFEN(spec.openingFen);
  const counts = {};
  counts[keyOf(st)] = 1;
  const ucis = [];
  let end = null;

  for (let i = 0; i < maxPlies; i++) {
    end = terminalResult(st);
    if (end) break;
    const color = st.turn === C.WHITE ? 'w' : 'b';
    AI.setNNUE(color === cand ? NNUE : null);
    const r = AI.think(C.toFEN(st), { level: 'master', timeMs: 1e9, maxDepth: depth, seed: ((spec.seed ?? 1) + i * 7919) >>> 0 });
    if (!r.move) { end = { result: 0.5, reason: 'nomove' }; break; }
    C.makeMove(st, r.move);
    ucis.push(r.uci);
    const k = keyOf(st);
    counts[k] = (counts[k] || 0) + 1;
    if (counts[k] >= 3) { end = { result: 0.5, reason: 'repetition' }; break; }
    if (i + 1 >= maxPlies) end = adjudicateClassic(st, adjCp);
  }
  if (!end) end = adjudicateClassic(st, adjCp);

  const score = cand === 'w' ? end.result : 1 - end.result;
  return { id: spec.id, candidateColor: cand, result: end.result, score, reason: end.reason, plies: ucis.length };
}

if (parentPort) {
  parentPort.on('message', (msg) => {
    if (!msg || msg.type !== 'match') return;
    try {
      const results = msg.tasks.map((t) => playBenchGame(t, msg.opts));
      parentPort.postMessage({ jobId: msg.jobId, results });
    } catch (err) {
      parentPort.postMessage({ jobId: msg.jobId, error: String((err && err.stack) || err) });
    }
  });
}
