/*
 * Self-play data generator worker for training/gen-data.mjs (worker_threads).
 *
 * Plays fixed-depth games with the handcrafted engine (same rules as
 * tools/tune.mjs: master level, no root noise, colour-agnostic, adjudication
 * at maxPlies) and records every quiet position as a 128-byte NNUE sample:
 *
 *   off 0      uint8   side to move (0 white, 1 black)
 *   off 1      uint8   result from white's view (0 loss, 1 draw, 2 win)
 *   off 2      int16   handcrafted eval in cp, side-to-move POV (baseline)
 *   off 4      uint8   number of white-perspective features (nW)
 *   off 5      uint8   number of black-perspective features (nB)
 *   off 6..65  uint16  nW active HalfKP ids (white king), padded with zeros
 *   off 66..125 uint16 nB active HalfKP ids (black king), padded with zeros
 *   off 126..127 int16  depth-limited search score in cp, side-to-move POV (teacher label)
 */
import { parentPort } from 'node:worker_threads';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const C = require(path.join(here, '..', 'js', 'core.js'));
const AI = require(path.join(here, '..', 'js', 'ai.js'));
const NNUE = require(path.join(here, '..', 'js', 'nnue.js'));

export const RECORD_BYTES = 128;
export const FIXED_LEVEL = 'master';

function keyOf(st) { return C.toFEN(st).split(' ').slice(0, 4).join(' '); }

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Material handicaps: balanced self-play almost never reaches a position where one side
// is a piece down, so an evaluation trained only on those positions never learns what
// material is worth. Start some games with one or two pieces removed from a random side.
function handicapFen(fen, rng) {
  const parts = fen.split(' ');
  const side = rng() < 0.5 ? 0 : 1; // 0 white, 1 black
  const count = rng() < 0.75 ? 1 : 2;
  const rows = parts[0].split('/').map((row) => {
    const out = [];
    for (const ch of row) {
      if (ch >= '1' && ch <= '8') { for (let k = 0; k < Number(ch); k++) out.push(''); } else out.push(ch);
    }
    return out; // 8 squares, rank 8 first
  });
  const isSide = (ch) => (ch !== '') && ((side === 0) === (ch === ch.toUpperCase()));
  const typeOf = (ch) => ch.toUpperCase();
  const removed = [];
  for (let n = 0; n < count; n++) {
    const types = [];
    for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
      const ch = rows[r][f];
      if (isSide(ch) && typeOf(ch) !== 'K' && types.indexOf(typeOf(ch)) < 0) types.push(typeOf(ch));
    }
    if (!types.length) break;
    const pickType = types[Math.floor(rng() * types.length)];
    const squares = [];
    for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
      const ch = rows[r][f];
      if (isSide(ch) && typeOf(ch) === pickType) squares.push([r, f]);
    }
    const [rr, ff] = squares[Math.floor(rng() * squares.length)];
    rows[rr][ff] = '';
    removed.push(pickType);
  }
  if (!removed.length) return null;
  const placement = rows.map((row) => {
    let s = '', empty = 0;
    for (const ch of row) {
      if (ch === '') { empty++; continue; }
      if (empty) { s += String(empty); empty = 0; }
      s += ch;
    }
    if (empty) s += String(empty);
    return s;
  }).join('/');
  const outFen = placement + ' ' + parts[1] + ' - - 0 ' + (parts[5] || '1');
  const st = C.fromFEN(outFen);
  // removing a piece must not leave the side that just moved in check
  if (C.inCheck(st, st.turn === C.WHITE ? C.BLACK : C.WHITE)) return null;
  return outFen;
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

function adjudicateClassic(st, adjCp) {
  const e = AI.evaluate(st); // handcrafted evaluation (setNNUE(null) at task start)
  const whiteEval = st.turn === C.WHITE ? e : -e;
  const result = whiteEval >= adjCp ? 1 : (whiteEval <= -adjCp ? 0 : 0.5);
  return { result, reason: 'adjudicated' };
}

export function playDataGame(spec, opts) {
  const depth = opts.depth ?? 4;
  const maxPlies = opts.maxPlies ?? 120;
  const adjCp = opts.adjCp ?? 150;
  const minSamplePly = opts.minSamplePly ?? 2;
  const sampleEvery = opts.sampleEvery ?? 1;

  AI.setNNUE(null);
  AI.resetWeights();
  let startFen = spec.openingFen;
  if (spec.handicap) {
    const rng = mulberry32(((spec.seed ?? 1) ^ 0x2f6e2b1) >>> 0);
    for (let t = 0; t < 12 && startFen === spec.openingFen; t++) {
      const h = handicapFen(spec.openingFen, rng);
      if (h) startFen = h;
    }
  }
  const st = C.fromFEN(startFen);
  const counts = {};
  counts[keyOf(st)] = 1;
  const samples = [];
  let lastWasTactical = false;
  let plies = 0;
  let end = null;

  for (let i = 0; i < maxPlies; i++) {
    end = terminalResult(st);
    if (end) break;
    const wantSample = i >= minSamplePly && !C.inCheck(st) && !lastWasTactical && (i - minSamplePly) % sampleEvery === 0;
    const r = AI.think(C.toFEN(st), { level: FIXED_LEVEL, timeMs: 1e9, maxDepth: depth, seed: ((spec.seed ?? 1) + i * 7919) >>> 0 });
    if (wantSample) {
      // static handcrafted eval and the depth-limited search score are both side-to-move POV
      let cp = Math.round(AI.evaluate(st));
      if (cp > 32767 || cp < -32768) cp = cp > 0 ? 32767 : -32768;
      let search = Math.round(st.turn === C.WHITE ? r.score : -r.score);
      if (!Number.isFinite(search)) search = 0;
      if (search > 2000) search = 2000;
      if (search < -2000) search = -2000;
      samples.push({
        stm: st.turn === C.WHITE ? 0 : 1,
        cp: cp,
        search: search,
        idsW: NNUE.featureIds(st, 0),
        idsB: NNUE.featureIds(st, 1)
      });
    }
    if (!r.move) { end = { result: 0.5, reason: 'nomove' }; break; }
    C.makeMove(st, r.move);
    lastWasTactical = st.uCaptured[st.ply - 1] !== 0 || C.movePromo(r.move) !== 0;
    plies++;
    const k = keyOf(st);
    counts[k] = (counts[k] || 0) + 1;
    if (counts[k] >= 3) { end = { result: 0.5, reason: 'repetition' }; break; }
    if (i + 1 >= maxPlies) end = adjudicateClassic(st, adjCp);
  }
  if (!end) end = adjudicateClassic(st, adjCp);

  const n = samples.length;
  const buf = Buffer.alloc(n * RECORD_BYTES);
  const code = end.result === 1 ? 2 : (end.result === 0 ? 0 : 1);
  for (let s = 0; s < n; s++) {
    const sm = samples[s];
    const off = s * RECORD_BYTES;
    buf[off] = sm.stm;
    buf[off + 1] = code;
    buf.writeInt16LE(sm.cp, off + 2);
    buf[off + 4] = sm.idsW.length;
    buf[off + 5] = sm.idsB.length;
    for (let j = 0; j < sm.idsW.length && j < 30; j++) buf.writeUInt16LE(sm.idsW[j], off + 6 + j * 2);
    for (let j = 0; j < sm.idsB.length && j < 30; j++) buf.writeUInt16LE(sm.idsB[j], off + 66 + j * 2);
    buf.writeInt16LE(sm.search, off + 126);
  }
  return { id: spec.id, result: end.result, reason: end.reason, plies, sampleCount: n, records: buf };
}

if (parentPort) {
  parentPort.on('message', (msg) => {
    if (!msg || msg.type !== 'gen') return;
    try {
      const results = msg.tasks.map((t) => playDataGame(t, msg.opts));
      const transfer = results.map((r) => r.records.buffer);
      parentPort.postMessage({ jobId: msg.jobId, results }, transfer);
    } catch (err) {
      parentPort.postMessage({ jobId: msg.jobId, error: String((err && err.stack) || err) });
    }
  });
}
