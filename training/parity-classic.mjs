/*
 * Dumps the handcrafted (classic) evaluation for the parity FENs so the Python
 * trainer can add it back when exporting a residual NNUE model.
 *
 *   node training/parity-classic.mjs
 *     -> training/parity_classic.json   { "<fen>": <int centipawns, side-to-move POV> }
 *
 * Node never auto-attaches the NNUE weights, so js/ai.js here is always the
 * handcrafted evaluator.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const require = createRequire(import.meta.url);
const C = require(path.join(root, 'js', 'core.js'));
const AI = require(path.join(root, 'js', 'ai.js'));
AI.setNNUE(null);

const fens = fs.readFileSync(path.join(here, 'parity_fens.txt'), 'utf8')
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith('#'));

const out = {};
for (const fen of fens) out[fen] = AI.evaluate(C.fromFEN(fen));
const target = path.join(here, 'parity_classic.json');
fs.writeFileSync(target, JSON.stringify(out, null, 2) + '\n', 'utf8');
console.log('classic parity: ' + fens.length + ' positions -> ' + path.relative(root, target));
