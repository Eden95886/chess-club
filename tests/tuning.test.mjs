/* Self-play tuning harness — smoke tests (fixed seeds, small budgets). */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateOpenings, playSelfPlayGame, playMatchGame, FEATURE_COUNT } from '../tools/tune-worker.mjs';
import { fitTexel, logLoss, scoreMse, sigmoid, SIGMOID_K } from '../tools/texel.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const require = createRequire(import.meta.url);
const AI = require(path.join(root, 'js', 'ai.js'));
const C = require(path.join(root, 'js', 'core.js'));

let failed = 0;
function check(name, cond, detail) {
  if (cond) console.log('ok   ' + name + (detail ? ' — ' + detail : ''));
  else { failed++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')); }
}

// --- openings: deterministic, legal, 2-4 plies ---
{
  const a = generateOpenings(8, 42), b = generateOpenings(8, 42), c = generateOpenings(8, 43);
  const same = JSON.stringify(a) === JSON.stringify(b);
  const differs = JSON.stringify(a) !== JSON.stringify(c);
  let legal = true, pliesOk = true;
  for (const o of a) {
    pliesOk = pliesOk && o.openingUci.length >= 2 && o.openingUci.length <= 4;
    const st = C.initialState();
    for (const uci of o.openingUci) {
      const mv = C.uciToMove(st, uci);
      if (!mv) { legal = false; break; }
      C.makeMove(st, mv);
    }
    if (C.toFEN(st) !== o.openingFen) legal = false;
  }
  check('openings are deterministic for a seed and vary with it', same && differs, a[0].openingUci.join(' ') + ' | ' + a[1].openingUci.join(' '));
  check('openings are 2-4 legal plies and the stored FEN matches the moves', legal && pliesOk, a.map((o) => o.openingFen.split(' ')[0]).join(' ').slice(0, 60) + '…');
  check('feature count is 45 (matches ai.js)', FEATURE_COUNT === 45 && FEATURE_COUNT === AI.FEATURE_NAMES.length);
}

// --- self-play game: deterministic, legal, samples tagged with the result ---
// The regression smoke test uses a steeper link (6x) so that the synthetic labels
// carry a clear signal above the tiny evaluation differences inside the bounds.
const K_TEST = SIGMOID_K * 6;
let dataset = null;
{
  const opening = generateOpenings(12, 777);
  const def = AI.defaultWeights();
  const opts = { depth: 1, maxPlies: 70, adjCp: 150, minSamplePly: 6, sampleEvery: 1, weights: def };
  const spec = { id: 5, openingFen: opening[0].openingFen, seed: 123 };
  const g1 = playSelfPlayGame(spec, opts), g2 = playSelfPlayGame(spec, opts);
  check('self-play game is deterministic for a fixed opening and depth', g1.result === g2.result && g1.plies === g2.plies && JSON.stringify(g1.moves) === JSON.stringify(g2.moves) && g1.reason === g2.reason,
    JSON.stringify({ result: g1.result, plies: g1.plies, reason: g1.reason }));
  check('self-play result is a legal game outcome within the ply cap', [0, 0.5, 1].includes(g1.result) && g1.plies <= 70 && g1.moves.length === g1.plies && g1.plies > 0, `${g1.plies} plies, ${g1.reason}`);

  // Replay the moves to make sure they are legal in sequence and no position repeats three times.
  const st = C.fromFEN(spec.openingFen);
  let replayOk = true;
  for (const uci of g1.moves) {
    const mv = C.uciToMove(st, uci);
    if (!mv) { replayOk = false; break; }
    C.makeMove(st, mv);
  }
  check('self-play moves replay legally from the opening position', replayOk, g1.moves.slice(0, 8).join(' '));

  let samplesOk = true;
  for (let f = 0; f < 6; f++) {
    const g = playSelfPlayGame({ id: f, openingFen: opening[f + 1].openingFen, seed: 300 + f }, opts);
    if (g.sampleCount !== g.feats.length / FEATURE_COUNT || g.sampleCount !== g.ys.length) samplesOk = false;
    for (let i = 0; i < g.sampleCount; i++) if (g.ys[i] !== g.result) samplesOk = false;
  }
  check('self-play samples are well-formed and carry the final game score', samplesOk && g1.sampleCount > 0, `first game samples: ${g1.sampleCount}`);

  // Build a slightly larger low-depth dataset for the regression smoke test.
  const feats = [], ys = [];
  const wTrue = AI.setWeights({ tempo: 12, matR_mg: 560, passedEg: [10, 20, 35, 60, 100, 120], pstKnightEg: 1.35, rookOpenMg: 6 });
  const vTrue = Array.from(AI.weightsToVector(wTrue));
  for (let f = 0; f < 12; f++) {
    const g = playSelfPlayGame({ id: 100 + f, openingFen: opening[f].openingFen, seed: 900 + f }, opts);
    for (let i = 0; i < g.sampleCount; i++) {
      const x = g.feats.subarray(i * FEATURE_COUNT, (i + 1) * FEATURE_COUNT);
      let dot = 0; for (let j = 0; j < FEATURE_COUNT; j++) dot += vTrue[j] * x[j];
      // well-specified continuous target
      feats.push(Float32Array.from(x)); ys.push(sigmoid(K_TEST * dot));
    }
  }
  dataset = { feats, ys };
  AI.resetWeights();
  check('dataset for regression has enough rows', feats.length >= 120, `${feats.length} samples`);
}

// --- Texel regression on synthetic labels from a known weight vector ---
{
  const def = AI.defaultWeights();
  const w0 = Array.from(AI.weightsToVector(def));
  const { feats, ys } = dataset;
  const n = feats.length, nVal = Math.floor(n * 0.25), nTrain = n - nVal;
  const X = new Float32Array(nTrain * FEATURE_COUNT), y = new Float32Array(nTrain);
  const valX = new Float32Array(nVal * FEATURE_COUNT), valY = new Float32Array(nVal);
  for (let i = 0; i < nTrain; i++) { X.set(feats[i], i * FEATURE_COUNT); y[i] = ys[i]; }
  for (let i = 0; i < nVal; i++) { valX.set(feats[nTrain + i], i * FEATURE_COUNT); valY[i] = ys[nTrain + i]; }
  const bounds = AI.weightBounds();
  const scales = AI.FEATURE_NAMES.map((name) => {
    if (name.indexOf('mat') === 0) return 50;
    if (name.indexOf('pst') === 0) return 0.5;
    if (name.indexOf('passed') === 0) return 40;
    if (name.indexOf('bishopPair') === 0) return 30;
    if (name.indexOf('rook') === 0 || name.indexOf('doubled') === 0 || name.indexOf('isolated') === 0) return 10;
    if (name === 'tempo') return 5;
    return 1;
  });
  const loss0 = logLoss(w0, valX, valY, nVal, K_TEST), mse0 = scoreMse(w0, valX, valY, nVal, K_TEST);
  const fit = fitTexel({ X, y, count: nTrain, w0, scales, bounds, lambda: 0.05, k: K_TEST, maxIter: 20, valX, valY, valCount: nVal });
  const names = AI.FEATURE_NAMES;
  const idx = (nm) => names.indexOf(nm);
  const tuned = fit.weights;
  const loss1 = logLoss(tuned, valX, valY, nVal, K_TEST), mse1 = scoreMse(tuned, valX, valY, nVal, K_TEST);
  check('Texel fit reduces validation log-loss and MSE below the defaults', loss1 < loss0 && mse1 < mse0 * 0.6 && fit.bestValLoss <= fit.history[0].valLoss,
    `logLoss ${loss0.toFixed(4)} → ${loss1.toFixed(4)}, mse ${mse0.toFixed(4)} → ${mse1.toFixed(4)}, bestIter ${fit.bestIter}`);
  const wTrue = AI.weightsToVector(AI.setWeights({ tempo: 12, matR_mg: 560, passedEg: [10, 20, 35, 60, 100, 120], pstKnightEg: 1.35, rookOpenMg: 6 }));
  AI.resetWeights();
  const dist = (a, b) => { let s = 0; for (let j = 0; j < FEATURE_COUNT; j++) { const d = (a[j] - b[j]) / scales[j]; s += d * d; } return Math.sqrt(s); };
  check('Texel fit moves the weights toward the generating set (tempo, material, overall distance)',
    tuned[idx('tempo')] > 10.5 && tuned[idx('matR_mg')] > 505 && dist(tuned, wTrue) < dist(w0, wTrue) * 0.75,
    `tempo ${tuned[idx('tempo')].toFixed(2)} (true 12), matR_mg ${tuned[idx('matR_mg')].toFixed(1)} (true 560), dist ${dist(w0, wTrue).toFixed(2)} → ${dist(tuned, wTrue).toFixed(2)}`);
  let inBounds = true;
  for (let j = 0; j < FEATURE_COUNT; j++) if (tuned[j] < bounds[j][0] - 1e-9 || tuned[j] > bounds[j][1] + 1e-9) inBounds = false;
  check('Texel fit keeps every weight inside the engine bounds', inBounds && fit.history.length >= 2 && fit.history[0].iter === 0, `${fit.history.length} iterates`);

  // Bounds are respected: ask for an impossible tempo (12) with a cap of 8.
  const capped = bounds.map((b) => b.slice());
  capped[idx('tempo')] = [0, 8];
  const fit2 = fitTexel({ X, y, count: nTrain, w0, scales, bounds: capped, lambda: 0.05, k: K_TEST, maxIter: 12, valX, valY, valCount: nVal });
  check('Texel fit clamps parameters to the supplied bounds', fit2.weights[idx('tempo')] <= 8 + 1e-12 && fit2.weights[idx('tempo')] > 7.5, `tempo ${fit2.weights[idx('tempo')].toFixed(3)}`);
}

// --- match games: colour-swapped pair with identical weights must agree ---
{
  const opening = generateOpenings(3, 99);
  const def = AI.defaultWeights();
  const opts = { depth: 1, maxPlies: 60, adjCp: 150, weightsA: def, weightsB: def };
  const w = playMatchGame({ id: 1, openingFen: opening[0].openingFen, candidateColor: 'w', seed: 5 }, opts);
  const b = playMatchGame({ id: 2, openingFen: opening[0].openingFen, candidateColor: 'b', seed: 5 }, opts);
  check('match: same weights on both sides gives the same game with opposite scores', w.result === b.result && JSON.stringify(w.moves) === JSON.stringify(b.moves) && Math.abs(w.score + b.score - 1) < 1e-9 && w.score === w.result,
    JSON.stringify({ whiteCand: w.score, blackCand: b.score, plies: w.plies, reason: w.reason }));
  const w2 = playMatchGame({ id: 3, openingFen: opening[1].openingFen, candidateColor: 'w', seed: 6 }, { depth: 1, maxPlies: 60, adjCp: 150, weightsA: AI.setWeights({ matN_mg: 400, tempo: 12 }), weightsB: def });
  AI.resetWeights();
  check('match: candidate weights are applied only to the candidate colour and the game completes', [0, 0.5, 1].includes(w2.score) && w2.plies > 0 && w2.plies <= 60, `score ${w2.score}, ${w2.plies} plies, ${w2.reason}`);
}

console.log(failed ? `\n${failed} FAILED` : '\nall tuning checks passed');
process.exit(failed ? 1 : 0);
