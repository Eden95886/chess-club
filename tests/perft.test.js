/* Perft suite: validates move generation, castling, en passant, promotion and pins. */
'use strict';
const C = require('../js/core.js');

const cases = [
  { name: 'startpos d1', fen: C.START_FEN, depth: 1, expect: 20 },
  { name: 'startpos d2', fen: C.START_FEN, depth: 2, expect: 400 },
  { name: 'startpos d3', fen: C.START_FEN, depth: 3, expect: 8902 },
  { name: 'startpos d4', fen: C.START_FEN, depth: 4, expect: 197281 },
  { name: 'startpos d5', fen: C.START_FEN, depth: 5, expect: 4865609 },
  { name: 'kiwipete d1', fen: 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', depth: 1, expect: 48 },
  { name: 'kiwipete d2', fen: 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', depth: 2, expect: 2039 },
  { name: 'kiwipete d3', fen: 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', depth: 3, expect: 97862 },
  { name: 'kiwipete d4', fen: 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', depth: 4, expect: 4085603 },
  { name: 'position3 d3', fen: '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', depth: 3, expect: 2812 },
  { name: 'position3 d4', fen: '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', depth: 4, expect: 43238 },
  { name: 'position3 d5', fen: '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', depth: 5, expect: 674624 },
  { name: 'position4 d3', fen: 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', depth: 3, expect: 9467 },
  { name: 'position4 d4', fen: 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', depth: 4, expect: 422333 },
  { name: 'position5 d3', fen: 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', depth: 3, expect: 62379 },
  { name: 'position5 d4', fen: 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', depth: 4, expect: 2103487 }
];

let failed = 0;
const t0 = Date.now();
for (const c of cases) {
  const st = C.fromFEN(c.fen);
  const start = Date.now();
  const got = C.perft(st, c.depth);
  const ok = got === c.expect;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${c.name.padEnd(14)} got ${String(got).padStart(8)} expected ${String(c.expect).padStart(8)}  (${Date.now() - start} ms)`);
  if (st.ply !== 0) { console.log('  !! state stack not balanced after perft'); failed++; }
  if (C.toFEN(st) !== c.fen) { console.log('  !! FEN changed after perft'); failed++; }
}
console.log(`\n${cases.length - failed}/${cases.length} passed in ${Date.now() - t0} ms`);
process.exit(failed ? 1 : 0);
