/*
 * Strength check: NNUE-evaluated engine vs handcrafted-evaluation engine.
 *
 *   node training/bench.mjs --openings 120 --depth 4 --workers 14 --seed 20261228
 *
 * Every held-out opening is played twice (candidate NNUE white, then black).
 * Fixed depth, master settings, no root noise; both sides share openings and
 * move seeds. Writes training/out/bench.json and docs/nnue-report.md.
 */
import { Worker } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateOpenings } from '../tools/tune-worker.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const argv = process.argv.slice(2);
function opt(name, def) {
  const i = argv.indexOf('--' + name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : def;
}
const config = {
  openings: parseInt(opt('openings', '120'), 10),
  depth: parseInt(opt('depth', '4'), 10),
  workers: Math.max(1, Math.min(parseInt(opt('workers', String(Math.max(1, Math.min(14, os.cpus().length - 2)))), 10), 32)),
  seed: (parseInt(opt('seed', '20261228'), 10) >>> 0),
  maxPlies: parseInt(opt('max-plies', '120'), 10),
  adjCp: parseInt(opt('adjudicate', '150'), 10),
  model: path.resolve(root, opt('model', 'training/out/nnue-model.json')),
  out: path.resolve(root, opt('out', 'training/out/bench.json')),
  report: path.resolve(root, opt('report', 'docs/nnue-report.md'))
};
const started = Date.now();
const log = (s) => { console.log('[' + ((Date.now() - started) / 1000).toFixed(1) + 's] ' + s); };
const rel = (p) => { try { return path.relative(root, p); } catch { return p; } };

function eloFromScore(p) { return (p > 0 && p < 1) ? -400 * Math.log10(1 / p - 1) : null; }
function fmtElo(v) { return v === null ? '—' : (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(0); }
function summarize(results) {
  let w = 0, d = 0, l = 0;
  for (const r of results) { if (r.score === 1) w++; else if (r.score === 0.5) d++; else l++; }
  const n = results.length;
  const p = n ? (w + 0.5 * d) / n : 0.5;
  const se = Math.sqrt(p * (1 - p) / Math.max(1, n));
  const lo = Math.max(0, p - 1.96 * se), hi = Math.min(1, p + 1.96 * se);
  return { games: n, wins: w, draws: d, losses: l, score: +p.toFixed(4), elo: eloFromScore(p), eloLo: eloFromScore(lo), eloHi: eloFromScore(hi) };
}

function makePool(size, modelPath) {
  const workerFile = path.join(here, 'bench-worker.mjs');
  const workers = [];
  for (let i = 0; i < size; i++) {
    const w = new Worker(workerFile, { workerData: { modelPath } });
    const slot = { w, job: null };
    w.on('message', (msg) => {
      const job = slot.job;
      if (!job) return;
      slot.job = null;
      if (msg.error) job.reject(new Error(msg.error)); else job.resolve(msg.results);
    });
    w.on('error', (e) => { if (slot.job) { slot.job.reject(e); slot.job = null; } else console.error('worker error', e); });
    workers.push(slot);
  }
  let seq = 0;
  async function runAll(tasks, opts) {
    let next = 0; const results = new Array(tasks.length); const chunk = 2;
    async function loop(slot) {
      for (;;) {
        const start = next;
        if (start >= tasks.length) return;
        next += chunk;
        const part = tasks.slice(start, start + chunk);
        const res = await new Promise((resolve, reject) => {
          slot.job = { resolve, reject };
          slot.w.postMessage({ type: 'match', jobId: ++seq, tasks: part, opts });
        });
        for (let j = 0; j < res.length; j++) results[start + j] = res[j];
      }
    }
    await Promise.all(workers.map(loop));
    return results;
  }
  async function close() { await Promise.all(workers.map((s) => s.w.terminate())); }
  return { runAll, close };
}

function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } }

function writeReport(bench, train) {
  const m = bench.match;
  const t = train ? train.model : null;
  const b = train ? train.baseline : null;
  const q = train ? train.model.quantizedValLogLoss : null;
  const verdict = m.elo !== null && m.eloLo !== null && m.eloLo > 0
    ? 'NNUE 평가가 통계적으로 유의하게 더 강합니다. `js/nnue-weights.js`를 기본 엔진 평가로 설치했습니다.'
    : (m.elo !== null && m.elo < 0
      ? 'NNUE 평가가 기본 손평가보다 약했습니다. 가중치는 설치하지 않았습니다.'
      : 'Elo 신뢰구간이 0을 포함합니다. 개선을 단정할 수 없어 기본 손평가를 유지합니다.');
  const lines = [];
  lines.push('# NNUE 평가 신경망 리포트');
  lines.push('');
  lines.push('> `training/train_nnue.py`와 `training/bench.mjs`가 생성한 기록입니다.');
  lines.push('');
  lines.push('## 요약');
  lines.push('');
  lines.push('- 구조: HalfKP(왕 칸 64 × 기물 10 × 칸 64 = 40,960 특징/관점) + 관점별 임베딩 ' + bench.model.hidden + '차원 2개를 이어 붙여 ' + bench.model.hidden1 + ' → ' + bench.model.hidden2 + ' → 1 (은닉층 출력은 0~1로 자르는 작은 신경망)');
  lines.push('- 학습 데이터: 엔진끼리 둔 판 ' + (bench.data.games ?? '?') + '판(탐색 깊이 ' + (bench.data.depth ?? '?') + '), 학습 표본 ' + bench.data.train + '개, 검증 표본 ' + bench.data.val + '개 (오프닝 분리)');
  if (t && b) {
    lines.push('- 검증 세트(판 결과 예측): 손평가 로그손실 ' + b.valLogLoss.toFixed(5) + ' / 점수 MSE ' + b.valMse.toFixed(5) + ' → NNUE 로그손실 ' + t.valLogLoss.toFixed(5) + ' / MSE ' + t.valMse.toFixed(5) + (q !== null ? ' (int16 정수로 바꾼 뒤 로그손실 ' + q.toFixed(5) + ')' : ''));
  }
  lines.push('- 검증 맞대결(NNUE vs 손평가, 탐색 깊이 ' + bench.config.depth + ', 오프닝 ' + bench.config.openings + '개 × 색 바꿔 2판 = ' + m.games + '판): **' + m.wins + '승 ' + m.draws + '무 ' + m.losses + '패**, 득점률 ' + (m.score * 100).toFixed(1) + '%, 추정 Elo **' + fmtElo(m.elo) + '** (95% 신뢰구간 ' + fmtElo(m.eloLo) + ' … ' + fmtElo(m.eloHi) + ')');
  lines.push('- 판정: ' + verdict);
  lines.push('');
  lines.push('## 학습 과정');
  lines.push('');
  lines.push('1. `node training/gen-data.mjs --games ' + bench.data.games + ' --val-games ' + bench.data.valGames + ' --depth ' + bench.data.depth + '` — 기본 손평가 엔진끼리 탐색 깊이를 맞춰 서로 두게 하고, 조용한 국면(체크가 아니고 직전 수가 잡기·승격이 아닐 때)마다 HalfKP 특징 ID와 판 결과(백 기준 1/0.5/0)를 128바이트 레코드로 저장합니다.');
  lines.push('2. `python training/train_nnue.py` — PyTorch(CPU)로 로지스틱 손실 BCEWithLogits(출력/400, 결과)을 Adam으로 줄이고, 검증 로그손실이 가장 낮은 에포크를 채택합니다. 임베딩은 int16 정수, 나머지 층은 float32로 바꿔 브라우저용 `js/nnue-weights.js`(base64)로 내보냅니다.');
  lines.push('3. `node training/bench.mjs` — 학습·검증에 쓰지 않은 오프닝에서 NNUE 엔진과 손평가 엔진의 탐색 깊이를 같게 맞춰 붙여 득점률과 Elo를 추정합니다.');
  lines.push('');
  if (train && train.history && train.history.length) {
    lines.push('### 에포크 기록');
    lines.push('');
    lines.push('| 에포크 | 학습 로그손실 | 검증 로그손실 | 검증 MSE | 시간(s) |');
    lines.push('| ---: | ---: | ---: | ---: | ---: |');
    for (const h of train.history) lines.push('| ' + h.epoch + ' | ' + h.trainLogLoss.toFixed(5) + ' | ' + h.valLogLoss.toFixed(5) + ' | ' + h.valMse.toFixed(5) + ' | ' + h.sec + ' |');
    lines.push('');
    lines.push('채택 에포크: ' + train.bestEpoch + ', 총 학습 시간 ' + train.elapsedSec + '초, 파라미터 ' + train.params.toLocaleString('en-US') + '개, 브라우저 가중치 파일 ' + Math.round(train.weightsJsBytes / 1024) + 'KB.');
    lines.push('');
  }
  lines.push('## 한계와 주의');
  lines.push('');
  lines.push('- 엔진끼리 둔 판 수천 판 수준은 NNUE를 제대로 학습하기에 충분히 큰 규모가 아닙니다. 표본을 늘리면(특히 판 결과 대신 더 강한 엔진의 평가 점수를 정답지로 쓰면) 더 나아질 여지가 큽니다.');
  lines.push('- 검증 맞대결은 탐색 깊이 ' + bench.config.depth + '에서만 쟀습니다. 실제 중급·고급 단계는 시간 제한 탐색이므로 깊이와 속도가 조금 달라질 수 있습니다.');
  lines.push('- Elo 95% 신뢰구간이 넓습니다(판 수 ' + m.games + '). 0을 포함하면 개선을 단정하지 않습니다.');
  lines.push('- 엔진은 여전히 알파-베타 탐색을 씁니다. 바뀐 것은 잎 노드의 정적 평가 함수뿐입니다.');
  lines.push('');
  fs.mkdirSync(path.dirname(bench.config.report), { recursive: true });
  fs.writeFileSync(bench.config.report, lines.join('\n'), 'utf8');
}

async function main() {
  log('config: ' + JSON.stringify(config));
  if (!fs.existsSync(config.model)) throw new Error('model not found: ' + config.model + ' (run training/train_nnue.py first)');
  const doc = JSON.parse(fs.readFileSync(config.model, 'utf8'));
  const openings = generateOpenings(config.openings, config.seed);
  const tasks = [];
  for (const o of openings) {
    for (const c of ['w', 'b']) {
      tasks.push({ id: o.id * 2 + (c === 'b' ? 1 : 0), openingFen: o.openingFen, candidateColor: c, seed: (config.seed + 9001 + o.id * 17) >>> 0 });
    }
  }
  log(`match: NNUE vs handcrafted, depth ${config.depth}, ${openings.length} openings x 2 colours, ${config.workers} workers ...`);
  const pool = makePool(config.workers, config.model);
  let results;
  try {
    results = await pool.runAll(tasks, { depth: config.depth, maxPlies: config.maxPlies, adjCp: config.adjCp });
  } finally {
    await pool.close();
  }
  const match = summarize(results);
  const reasons = {};
  let plies = 0;
  for (const r of results) { reasons[r.reason] = (reasons[r.reason] || 0) + 1; plies += r.plies; }
  log(`match done: W ${match.wins} D ${match.draws} L ${match.losses}  score ${match.score}  Elo ${fmtElo(match.elo)} (95% CI ${fmtElo(match.eloLo)} … ${fmtElo(match.eloHi)})`);

  let dataMeta = readJson(path.join(root, 'training', 'data', 'meta.json')) || {};
  const train = readJson(path.join(root, 'training', 'out', 'train-report.json'));
  const bench = {
    v: 1, generatedAt: new Date().toISOString(), elapsedSec: +((Date.now() - started) / 1000).toFixed(1),
    config: { ...config, model: rel(config.model), out: rel(config.out), report: rel(config.report) },
    model: { hidden: doc.hidden, hidden1: doc.hidden1, hidden2: doc.hidden2, modelMeta: doc.meta },
    data: {
      games: dataMeta.train ? dataMeta.train.games : null, valGames: dataMeta.val ? dataMeta.val.games : null,
      depth: dataMeta.config ? dataMeta.config.depth : null, seed: dataMeta.config ? dataMeta.config.seed : null,
      train: train ? train.samples.train : null, val: train ? train.samples.val : null
    },
    match: { ...match, avgPlies: +(plies / Math.max(1, results.length)).toFixed(1), reasons }
  };
  fs.mkdirSync(path.dirname(config.out), { recursive: true });
  fs.writeFileSync(config.out, JSON.stringify(bench, null, 2) + '\n', 'utf8');
  writeReport(bench, train);
  log(`wrote ${rel(config.out)}, ${rel(config.report)}`);
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
