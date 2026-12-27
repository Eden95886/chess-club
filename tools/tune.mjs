#!/usr/bin/env node
/*
 * Offline tuning of the 체스 클럽 evaluation weights from engine-vs-engine games.
 *
 *   node tools/tune.mjs [--games 480] [--val-games 48] [--depth 3] [--workers 8]
 *                       [--seed 20261226] [--lambda 20] [--max-iter 14]
 *                       [--max-plies 120] [--adjudicate 150] [--apply]
 *
 * Pipeline
 *   1. Generate deterministic random openings (2-4 calm plies) from the seed.
 *   2. Self-play them with the current default weights at fixed depth and collect
 *      quiet positions (feature vector, final game score from white's view).
 *   3. Fit the 45 linear evaluation weights with Texel-style logistic regression
 *      (Newton / IRLS, ridge-regularised toward the defaults, bounded).
 *   4. Validate on unseen self-play games: log-loss / MSE, default vs tuned.
 *   5. Play a colour-swapped match on unseen openings: tuned vs default, estimate Elo.
 *   6. Write tools/out/{weights.json,eval-weights.js,report.json} and docs/tuning-report.md.
 *      With --apply also install js/eval-weights.js (loaded by index.html and worker.js).
 *
 * Nothing here runs in the browser during play: the page only ever loads a fixed weight set.
 */
import { Worker } from 'node:worker_threads';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { fitTexel, logLoss, scoreMse, SIGMOID_K } from './texel.mjs';
import { generateOpenings } from './tune-worker.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const require = createRequire(import.meta.url);
const AI = require(path.join(root, 'js', 'ai.js'));
const FC = AI.FEATURE_NAMES.length;

/* ---------- CLI ---------- */
const argv = process.argv.slice(2);
function flag(name) { return argv.includes('--' + name); }
function opt(name, def) {
  const i = argv.indexOf('--' + name);
  if (i === -1) return def;
  const v = argv[i + 1];
  if (v === undefined || v.startsWith('--')) return true;
  const n = Number(v);
  return Number.isFinite(n) ? n : v;
}
const config = {
  games: Number(opt('games', 480)),
  valGames: Number(opt('val-games', 48)),
  depth: Number(opt('depth', 3)),
  matchDepth: Number(opt('match-depth', opt('depth', 3))),
  workers: Number(opt('workers', Math.min(8, Math.max(1, os.cpus().length - 1)))),
  seed: Number(opt('seed', 20261226)),
  lambda: Number(opt('lambda', 20)),
  maxIter: Number(opt('max-iter', 14)),
  maxPlies: Number(opt('max-plies', 120)),
  adjudicate: Number(opt('adjudicate', 150)),
  minSamplePly: Number(opt('min-sample-ply', 6)),
  sampleEvery: Number(opt('sample-every', 1)),
  apply: flag('apply'),
  outDir: path.resolve(root, String(opt('out', 'tools/out'))),
  reportPath: path.resolve(root, String(opt('report', 'docs/tuning-report.md'))),
};
const startedAt = new Date();
const t0 = Date.now();
const log = (...a) => console.log('[' + ((Date.now() - t0) / 1000).toFixed(1) + 's]', ...a);

/* ---------- worker pool ---------- */
function makePool(size) {
  const workers = [];
  for (let i = 0; i < size; i++) workers.push(new Worker(new URL('./tune-worker.mjs', import.meta.url)));
  let seq = 0;
  function run(type, tasks, opts) {
    const chunks = workers.map(() => []);
    tasks.forEach((t, i) => chunks[i % workers.length].push(t));
    return Promise.all(chunks.map((chunk, i) => new Promise((resolve, reject) => {
      if (!chunk.length) { resolve([]); return; }
      const w = workers[i], id = ++seq;
      const onMsg = (m) => {
        if (!m || m.jobId !== id) return;
        w.off('message', onMsg); w.off('error', onErr);
        if (m.error) reject(new Error(m.error)); else resolve(m.results);
      };
      const onErr = (e) => { w.off('message', onMsg); reject(e); };
      w.on('message', onMsg); w.on('error', onErr);
      w.postMessage({ jobId: id, type, tasks: chunk, opts });
    }))).then((parts) => parts.flat());
  }
  return { run, close: () => Promise.all(workers.map((w) => w.terminate())), size: workers.length };
}

/* ---------- helpers ---------- */
function packSamples(games) {
  let total = 0;
  for (const g of games) total += g.sampleCount;
  const X = new Float32Array(total * FC), y = new Float32Array(total);
  let n = 0;
  for (const g of games) { X.set(g.feats, n * FC); y.set(g.ys, n); n += g.sampleCount; }
  return { X, y, count: total };
}
function gameStats(games) {
  let white = 0, draws = 0, black = 0, plies = 0, samples = 0;
  const reasons = {};
  for (const g of games) {
    if (g.result === 1) white++; else if (g.result === 0) black++; else draws++;
    plies += g.plies; samples += g.sampleCount;
    reasons[g.reason] = (reasons[g.reason] || 0) + 1;
  }
  const n = Math.max(1, games.length);
  return { games: games.length, whiteWins: white, draws, blackWins: black, avgPlies: +(plies / n).toFixed(1), samples, reasons };
}
function eloFromScore(p) { return (p > 0 && p < 1) ? -400 * Math.log10(1 / p - 1) : null; }
function fmtElo(v) { return v === null ? '—' : (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(0); }
function fmtNum(v) { return (Math.round(v * 100) / 100).toString(); }
function summarizeMatch(results) {
  let w = 0, d = 0, l = 0;
  for (const r of results) { if (r.score === 1) w++; else if (r.score === 0.5) d++; else l++; }
  const n = results.length;
  const p = n ? (w + 0.5 * d) / n : 0.5;
  const se = Math.sqrt(p * (1 - p) / Math.max(1, n));
  const lo = Math.max(0, p - 1.96 * se), hi = Math.min(1, p + 1.96 * se);
  return { games: n, wins: w, draws: d, losses: l, score: +p.toFixed(4), elo: eloFromScore(p), eloLo: eloFromScore(lo), eloHi: eloFromScore(hi) };
}
function paramScales() {
  return AI.FEATURE_NAMES.map((name) => {
    if (name.indexOf('mat') === 0) return 50;
    if (name.indexOf('pst') === 0) return 0.5;
    if (name.indexOf('passed') === 0) return 40;
    if (name.indexOf('bishopPair') === 0) return 30;
    if (name.indexOf('rook') === 0) return 10;
    if (name.indexOf('doubled') === 0 || name.indexOf('isolated') === 0) return 10;
    if (name === 'tempo') return 5;
    return 1;
  });
}

/* ---------- main ---------- */
let pool = null;
try {
  log(`config: ${JSON.stringify(config)}`);
  const defaultWeights = AI.defaultWeights();
  const w0 = Array.from(AI.weightsToVector(defaultWeights));
  const bounds = AI.weightBounds();
  const scales = paramScales();
  pool = makePool(Math.max(1, Math.min(config.workers, 32)));

  const trainOpenings = generateOpenings(config.games, config.seed >>> 0);
  const valOpenings = generateOpenings(config.valGames, (config.seed ^ 0x9e3779b9) >>> 0);
  const trainTasks = trainOpenings.map((o) => ({ id: o.id, openingFen: o.openingFen, seed: (config.seed + o.id * 131) >>> 0 }));
  const valTasks = valOpenings.map((o) => ({ id: o.id, openingFen: o.openingFen, seed: ((config.seed ^ 0x5bd1e995) + o.id * 131) >>> 0 }));
  const baseOpts = { depth: config.depth, maxPlies: config.maxPlies, adjCp: config.adjudicate, minSamplePly: config.minSamplePly, sampleEvery: config.sampleEvery, weights: defaultWeights };

  log(`self-play: ${config.games} games, depth ${config.depth}, ${pool.size} workers ...`);
  let tp = Date.now();
  const trainGames = await pool.run('selfplay', trainTasks, baseOpts);
  const trainStats = gameStats(trainGames);
  log(`train self-play done in ${((Date.now() - tp) / 1000).toFixed(1)}s: ${JSON.stringify(trainStats)}`);

  log(`validation self-play: ${config.valGames} games ...`);
  tp = Date.now();
  const valGamesRaw = await pool.run('selfplay', valTasks, baseOpts);
  const valStats = gameStats(valGamesRaw);
  log(`validation self-play done in ${((Date.now() - tp) / 1000).toFixed(1)}s: ${JSON.stringify(valStats)}`);

  const train = packSamples(trainGames);
  const val = packSamples(valGamesRaw);
  log(`samples: train ${train.count}, validation ${val.count}`);
  if (train.count < 200 || val.count < 40) throw new Error('not enough samples — raise --games / --val-games or lower --min-sample-ply');

  log(`fitting ${FC} weights (lambda ${config.lambda}, max ${config.maxIter} Newton steps) ...`);
  tp = Date.now();
  const fit = fitTexel({
    X: train.X, y: train.y, count: train.count, w0, scales, bounds,
    lambda: config.lambda, k: SIGMOID_K, maxIter: config.maxIter,
    valX: val.X, valY: val.y, valCount: val.count
  });
  log(`fit done in ${((Date.now() - tp) / 1000).toFixed(1)}s, best iteration ${fit.bestIter}`);
  for (const h of fit.history) {
    log(`  iter ${String(h.iter).padStart(2)}  train ${h.trainLoss.toFixed(5)} (mse ${h.trainMse.toFixed(4)})  val ${h.valLoss.toFixed(5)} (mse ${h.valMse.toFixed(4)})`);
  }

  const tunedVec = fit.weights.slice();
  const tunedWeights = AI.weightsFromVector(tunedVec);
  const appliedVec = Array.from(AI.weightsToVector(tunedWeights)); // after clamping/normalisation
  AI.resetWeights();

  const metrics = {
    default: {
      trainLoss: logLoss(w0, train.X, train.y, train.count), trainMse: scoreMse(w0, train.X, train.y, train.count),
      valLoss: logLoss(w0, val.X, val.y, val.count), valMse: scoreMse(w0, val.X, val.y, val.count)
    },
    tuned: {
      trainLoss: logLoss(appliedVec, train.X, train.y, train.count), trainMse: scoreMse(appliedVec, train.X, train.y, train.count),
      valLoss: logLoss(appliedVec, val.X, val.y, val.count), valMse: scoreMse(appliedVec, val.X, val.y, val.count)
    }
  };
  log(`val log-loss  default ${metrics.default.valLoss.toFixed(5)} → tuned ${metrics.tuned.valLoss.toFixed(5)}   (mse ${metrics.default.valMse.toFixed(4)} → ${metrics.tuned.valMse.toFixed(4)})`);

  const changes = [];
  for (let i = 0; i < FC; i++) {
    const d = appliedVec[i] - w0[i];
    if (Math.abs(d) > 1e-9) changes.push({ name: AI.FEATURE_NAMES[i], from: w0[i], to: appliedVec[i], delta: d, lo: bounds[i][0], hi: bounds[i][1] });
  }
  log(`changed parameters: ${changes.length} of ${FC}`);
  for (const c of changes) log(`  ${c.name.padEnd(14)} ${String(fmtNum(c.from)).padStart(8)} → ${String(fmtNum(c.to)).padStart(8)}  (${c.delta >= 0 ? '+' : ''}${fmtNum(c.delta)})`);

  log(`validation match: tuned vs default, depth ${config.matchDepth}, ${valOpenings.length} openings x 2 colours ...`);
  tp = Date.now();
  const matchTasks = [];
  valOpenings.forEach((o, i) => {
    matchTasks.push({ id: i * 2, openingFen: o.openingFen, candidateColor: 'w', seed: (config.seed + 9001 + i * 17) >>> 0 });
    matchTasks.push({ id: i * 2 + 1, openingFen: o.openingFen, candidateColor: 'b', seed: (config.seed + 9001 + i * 17) >>> 0 });
  });
  const matchRaw = await pool.run('match', matchTasks, { depth: config.matchDepth, maxPlies: config.maxPlies, adjCp: config.adjudicate, weightsA: tunedWeights, weightsB: defaultWeights });
  const match = summarizeMatch(matchRaw);
  log(`match done in ${((Date.now() - tp) / 1000).toFixed(1)}s: W ${match.wins} D ${match.draws} L ${match.losses}  score ${match.score}  Elo ${fmtElo(match.elo)} (95% CI ${fmtElo(match.eloLo)} … ${fmtElo(match.eloHi)})`);

  /* ---------- outputs ---------- */
  fs.mkdirSync(config.outDir, { recursive: true });
  fs.mkdirSync(path.dirname(config.reportPath), { recursive: true });
  const meta = {
    createdAt: startedAt.toISOString(),
    elapsedSeconds: +((Date.now() - t0) / 1000).toFixed(1),
    command: 'node tools/tune.mjs ' + argv.join(' '),
    config, trainStats, valStats, samples: { train: train.count, validation: val.count },
    fitHistory: fit.history, bestIter: fit.bestIter, metrics, match, changes
  };
  const weightsDoc = { v: 1, meta, weights: tunedWeights };
  fs.writeFileSync(path.join(config.outDir, 'weights.json'), JSON.stringify(weightsDoc, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(config.outDir, 'report.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8');
  const weightsJs = '/* Generated by tools/tune.mjs on ' + meta.createdAt + ' — tuned evaluation weights, applied on top of the defaults in js/ai.js. Do not edit by hand. */\n' +
    '(function (g) {\n  g.ChessEvalWeights = ' + JSON.stringify(tunedWeights, null, 2).replace(/\n/g, '\n  ') + ';\n})(typeof globalThis !== \'undefined\' ? globalThis : this);\n';
  fs.writeFileSync(path.join(config.outDir, 'eval-weights.js'), weightsJs, 'utf8');

  const betterVal = metrics.tuned.valLoss < metrics.default.valLoss;
  const betterMatch = match.elo !== null && match.eloLo !== null && match.eloLo > 0;
  const applyNow = config.apply;
  if (applyNow) fs.writeFileSync(path.join(root, 'js', 'eval-weights.js'), weightsJs, 'utf8');

  const rows = changes.map((c) => `| \`${c.name}\` | ${fmtNum(c.from)} | ${fmtNum(c.to)} | ${c.delta >= 0 ? '+' : ''}${fmtNum(c.delta)} | [${c.lo}, ${c.hi}] |`).join('\n');
  const histRows = fit.history.map((h) => `| ${h.iter} | ${h.trainLoss.toFixed(5)} | ${h.trainMse.toFixed(4)} | ${h.valLoss.toFixed(5)} | ${h.valMse.toFixed(4)} |`).join('\n');
  const reasonKo = { repetition: '같은 국면 반복', adjudicated: '형세 판정', checkmate: '체크메이트', stalemate: '스테일메이트', material: '기물 부족' };
  const fmtReasons = (r) => Object.keys(r).sort((a, b) => r[b] - r[a]).map((k) => (reasonKo[k] || k) + ' ' + r[k]).join(', ');
  const report = `# 평가 가중치 튜닝 리포트 (엔진끼리 둔 판으로 학습)

> \`tools/tune.mjs\`가 생성했습니다. (${meta.createdAt}, ${meta.elapsedSeconds}초 소요)

## 요약

- 엔진끼리 둔 판 ${trainStats.games}판(학습) + ${valStats.games}판(검증), 탐색 깊이 ${config.depth}, 무작위 오프닝 2–4수, 작업 스레드 ${pool.size}개
- 표본 ${train.count.toLocaleString()}개(학습) / ${val.count.toLocaleString()}개(검증) — 체크가 아니고 직전 수가 잡기나 승격이 아닌 조용한 국면
- 검증 로그손실 **${metrics.default.valLoss.toFixed(5)} → ${metrics.tuned.valLoss.toFixed(5)}** (${betterVal ? '좋아짐' : '좋아지지 않음'}, 낮을수록 좋음), 점수 MSE ${metrics.default.valMse.toFixed(4)} → ${metrics.tuned.valMse.toFixed(4)}
- 검증 맞대결(튜닝 vs 기본, 같은 오프닝을 색 바꿔 두 판, 탐색 깊이 ${config.matchDepth}): **${match.wins}승 ${match.draws}무 ${match.losses}패**, 득점률 ${(match.score * 100).toFixed(1)}%, 추정 Elo **${fmtElo(match.elo)}** (95% 신뢰구간 ${fmtElo(match.eloLo)} … ${fmtElo(match.eloHi)})
- 브라우저에 적용(js/eval-weights.js 설치): **${applyNow ? '예 (--apply)' : '아니오 (도구 출력만 생성)'}**

## 방법

1. 시드 ${config.seed}로 오프닝을 만듭니다(같은 시드면 늘 같은 2–4수, 폰·나이트 위주의 합법 수. 이후는 엔진이 둡니다).
2. 기본 가중치를 쓰는 엔진끼리 탐색 깊이를 ${config.depth}수로 맞춰 서로 두게 합니다(고급 단계와 같은 설정에서 첫 수를 고를 때의 무작위 흔들림만 뺀 것). 판은 체크메이트·스테일메이트·50수 규칙·기물 부족·같은 국면 세 번 반복으로 끝나고, 최대 ${config.maxPlies}수(백·흑 합쳐)에 이르면 형세 평가가 ${config.adjudicate}cp 이상 기운 쪽의 승으로, 아니면 무승부로 판정합니다.
3. 조용한 국면에서 \`extractFeatures()\` 특징 45개를 뽑고, 최종 결과(백 기준 1 / 0.5 / 0)를 목표로 \`p = sigmoid(ln(10)/400 · w·x)\`를 학습합니다.
4. Newton(IRLS) 반복으로 로그손실과 기본값 쪽 릿지 정규화(λ=${config.lambda}, 파라미터별 스케일)를 함께 줄이고, 매 반복 검증 로그손실이 가장 낮은 가중치를 고릅니다. 모든 값은 \`ai.js\`의 허용 범위 안에서 고정됩니다.
5. 검증 오프닝(학습에 쓰지 않은 ${valOpenings.length}개)에서 기본 vs 튜닝 가중치로 색을 바꿔가며 맞대결을 두어 강도를 확인합니다.

## 엔진끼리 둔 판 통계

| 구분 | 판 수 | 백 승 | 무승부 | 흑 승 | 평균 수(백·흑 합계) | 표본 | 종료 사유 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 학습 | ${trainStats.games} | ${trainStats.whiteWins} | ${trainStats.draws} | ${trainStats.blackWins} | ${trainStats.avgPlies} | ${trainStats.samples} | ${fmtReasons(trainStats.reasons)} |
| 검증 | ${valStats.games} | ${valStats.whiteWins} | ${valStats.draws} | ${valStats.blackWins} | ${valStats.avgPlies} | ${valStats.samples} | ${fmtReasons(valStats.reasons)} |

## 학습 과정

| 반복 | 학습 로그손실 | 학습 점수 MSE | 검증 로그손실 | 검증 점수 MSE |
| ---: | ---: | ---: | ---: | ---: |
${histRows}

채택한 반복: **${fit.bestIter}** (검증 로그손실 최소)

## 바뀐 가중치 (${changes.length}/${FC})

| 파라미터 | 기본값 | 튜닝값 | 변화 | 허용 범위 |
| --- | ---: | ---: | ---: | --- |
${rows || '| (변화 없음) | | | | |'}

## 해석과 한계

- 이 도구는 오프라인 개발 단계에서만 돌아갑니다. 브라우저는 게임 중에 학습하지 않고, 완성된 고정 가중치 파일만 읽습니다.
- 엔진끼리 둔 판은 탐색 깊이 ${config.depth}에서 진행되었습니다. 깊은 탐색(중급·고급)에서도 이득이 유지되는지는 검증 맞대결과 실제 판으로 확인해야 합니다.
- 표본이 수천 판 수준이면 신뢰구간이 넓습니다. Elo 추정치의 95% 구간이 0을 포함하면 "개선"이라고 단정하지 않습니다.
- 오프닝이 무작위 2–4수라 실제 플레이어의 오프닝 분포와는 다릅니다. 과적합을 줄이려면 \`--games\`, \`--val-games\`, \`--seed\`를 바꿔 반복 실행해 결과가 안정적인지 확인하세요.

## 재현

\`\`\`bash
${meta.command}
\`\`\`

- 결과 파일: \`tools/out/weights.json\`, \`tools/out/eval-weights.js\`, \`tools/out/report.json\`
- 적용하려면 \`--apply\`를 붙여 다시 실행합니다. 기본값일 때 \`js/eval-weights.js\`는 비어 있는 자리표시자이고(엔진은 \`js/ai.js\`의 기본 가중치 사용), \`--apply\`가 이 파일을 튜닝 값으로 덮어씁니다. \`index.html\`과 \`js/worker.js\`는 \`js/ai.js\`보다 먼저 이 파일을 읽습니다.
`;
  fs.writeFileSync(config.reportPath, report, 'utf8');
  log(`wrote ${path.relative(root, config.reportPath)}, ${path.relative(root, path.join(config.outDir, 'weights.json'))}${applyNow ? ', js/eval-weights.js' : ''}`);
  log(`verdict: valLoss ${betterVal ? 'improved' : 'not improved'}, match CI above 0: ${betterMatch}`);
} catch (err) {
  console.error('TUNE FAILED:', (err && err.stack) || err);
  process.exitCode = 1;
} finally {
  if (pool) await pool.close();
}
