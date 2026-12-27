/*
 * Generate self-play training data for the NNUE-style evaluation network.
 *
 *   node training/gen-data.mjs --games 4000 --val-games 300 --depth 4 --workers 14 --seed 20261227
 *
 * Writes training/data/train.bin and training/data/val.bin (128-byte records,
 * see training/gen-worker.mjs) plus training/data/meta.json. Openings come
 * from the same deterministic generator the tuning tool uses; train and
 * validation use disjoint opening sets (different seeds).
 */
import { Worker } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateOpenings } from '../tools/tune-worker.mjs';
import { RECORD_BYTES } from './gen-worker.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const argv = process.argv.slice(2);
function opt(name, def) {
  const i = argv.indexOf('--' + name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : def;
}
const config = {
  games: parseInt(opt('games', '4000'), 10),
  valGames: parseInt(opt('val-games', '300'), 10),
  depth: parseInt(opt('depth', '4'), 10),
  valDepth: parseInt(opt('val-depth', opt('depth', '4')), 10),
  workers: Math.max(1, Math.min(parseInt(opt('workers', String(Math.max(1, Math.min(14, os.cpus().length - 2)))), 10), 32)),
  seed: (parseInt(opt('seed', '20261227'), 10) >>> 0),
  out: path.resolve(root, opt('out', 'training/data')),
  maxPlies: parseInt(opt('max-plies', '120'), 10),
  adjCp: parseInt(opt('adjudicate', '150'), 10),
  minSamplePly: parseInt(opt('min-sample-ply', '2'), 10),
  sampleEvery: parseInt(opt('sample-every', '1'), 10),
  handicap: Math.max(0, Math.min(1, parseFloat(opt('handicap', '0')) || 0))
};

const started = Date.now();
const log = (s) => { console.log('[' + ((Date.now() - started) / 1000).toFixed(1) + 's] ' + s); };

function makePool(size) {
  const workerFile = path.join(here, 'gen-worker.mjs');
  const workers = [];
  for (let i = 0; i < size; i++) {
    const w = new Worker(workerFile);
    w.on('error', (e) => { console.error('worker error', e); });
    workers.push({ w, job: null });
  }
  let seq = 0;
  function runOn(slot, tasks, opts) {
    return new Promise((resolve, reject) => {
      slot.job = { resolve, reject };
      slot.w.postMessage({ type: 'gen', jobId: ++seq, tasks, opts });
    });
  }
  for (const slot of workers) {
    slot.w.on('message', (msg) => {
      const job = slot.job;
      if (!job) return;
      slot.job = null;
      if (msg.error) job.reject(new Error(msg.error));
      else job.resolve(msg.results);
    });
  }
  async function runAll(tasks, opts, onProgress) {
    let next = 0, done = 0;
    const results = new Array(tasks.length);
    const chunk = 8;
    async function workerLoop(slot) {
      for (;;) {
        const start = next;
        if (start >= tasks.length) return;
        next += chunk;
        const part = tasks.slice(start, start + chunk);
        const res = await runOn(slot, part, opts);
        for (let j = 0; j < res.length; j++) results[start + j] = res[j];
        done += res.length;
        if (onProgress) onProgress(done);
      }
    }
    await Promise.all(workers.map(workerLoop));
    return results;
  }
  async function close() { await Promise.all(workers.map((s) => s.w.terminate())); }
  return { size, runAll, close };
}

function summarize(games) {
  let white = 0, draws = 0, black = 0, plies = 0, samples = 0;
  const reasons = {};
  for (const g of games) {
    if (g.result === 1) white++; else if (g.result === 0) black++; else draws++;
    plies += g.plies; samples += g.sampleCount;
    reasons[g.reason] = (reasons[g.reason] || 0) + 1;
  }
  const n = Math.max(1, games.length);
  return {
    games: games.length, whiteWins: white, draws, blackWins: black,
    avgPlies: +(plies / n).toFixed(1), samples,
    samplesPerGame: +(samples / n).toFixed(1), reasons
  };
}

function writeSet(dir, name, games, info) {
  const buffers = games.map((g) => g.records);
  const bytes = buffers.reduce((a, b) => a + b.length, 0);
  fs.writeFileSync(path.join(dir, name + '.bin'), Buffer.concat(buffers, bytes));
  return { file: name + '.bin', bytes, records: bytes / RECORD_BYTES, ...info };
}

async function main() {
  fs.mkdirSync(config.out, { recursive: true });
  log('config: ' + JSON.stringify(config));
  const pool = makePool(config.workers);
  try {
    const baseOpts = { maxPlies: config.maxPlies, adjCp: config.adjCp, minSamplePly: config.minSamplePly, sampleEvery: config.sampleEvery };

    // ---- training set ----
    const trainOpenings = generateOpenings(config.games, config.seed);
    // material-handicap games are spread evenly across the training set (deterministic)
    const trainTasks = trainOpenings.map((o) => ({
      id: o.id, openingFen: o.openingFen, seed: (config.seed + o.id * 131) >>> 0,
      handicap: config.handicap > 0 && ((o.id * 2654435761) >>> 0) % 1000000 < Math.round(config.handicap * 1000000)
    }));
    log(`train self-play: ${trainTasks.length} games, depth ${config.depth}, ${pool.size} workers ...`);
    let lastLog = 0;
    const tTrain = Date.now();
    const trainGames = await pool.runAll(trainTasks, { ...baseOpts, depth: config.depth }, (done) => {
      if (done - lastLog >= Math.max(50, Math.floor(trainTasks.length / 5)) || done === trainTasks.length) {
        lastLog = done;
        log(`  train ${done}/${trainTasks.length}`);
      }
    });
    const trainStats = summarize(trainGames);
    log(`train done in ${((Date.now() - tTrain) / 1000).toFixed(1)}s: W ${trainStats.whiteWins} D ${trainStats.draws} B ${trainStats.blackWins}, avg ${trainStats.avgPlies} plies, samples ${trainStats.samples}`);
    const trainInfo = writeSet(config.out, 'train', trainGames, trainStats);

    // ---- validation set ----
    let valInfo = null;
    if (config.valGames > 0) {
      const valOpenings = generateOpenings(config.valGames, (config.seed ^ 0x9e3779b9) >>> 0);
      const valTasks = valOpenings.map((o) => ({ id: o.id, openingFen: o.openingFen, seed: ((config.seed ^ 0x5bd1e995) + o.id * 131) >>> 0 }));
      log(`validation self-play: ${valTasks.length} games, depth ${config.valDepth} ...`);
      const tVal = Date.now();
      const valGames = await pool.runAll(valTasks, { ...baseOpts, depth: config.valDepth });
      const valStats = summarize(valGames);
      log(`validation done in ${((Date.now() - tVal) / 1000).toFixed(1)}s: W ${valStats.whiteWins} D ${valStats.draws} B ${valStats.blackWins}, avg ${valStats.avgPlies} plies, samples ${valStats.samples}`);
      valInfo = writeSet(config.out, 'val', valGames, valStats);
    }

    const meta = {
      v: 1, recordBytes: RECORD_BYTES, featureCount: 40960, generatedAt: new Date().toISOString(),
      elapsedSec: +((Date.now() - started) / 1000).toFixed(1),
      config, train: trainInfo, val: valInfo
    };
    fs.writeFileSync(path.join(config.out, 'meta.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8');
    log(`wrote ${path.relative(root, config.out)}/train.bin (${trainInfo.records} records)` + (valInfo ? `, val.bin (${valInfo.records} records)` : '') + `, meta.json`);
  } finally {
    await pool.close();
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
