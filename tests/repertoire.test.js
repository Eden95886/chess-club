/* Opening repertoire memory — unit checks (no browser needed). */
'use strict';
const R = require('../js/repertoire.js');

let failed = 0;
function check(name, cond, detail) {
  if (cond) console.log('ok   ' + name + (detail ? ' — ' + detail : ''));
  else { failed++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')); }
}
const mv = (uci, color, san) => ({ uci, color, san });

// Player is white, engine is black. Player wins (engine loss).
const LOSS_A = [
  mv('e2e4', 'w', 'e4'), mv('e7e5', 'b', 'e5'),
  mv('g1f3', 'w', 'Nf3'), mv('b8c6', 'b', 'Nc6'),
  mv('f1b5', 'w', 'Bb5'), mv('g8f6', 'b', 'Nf6')
];
// Same opening, shorter, drawn.
const DRAW_B = [
  mv('e2e4', 'w', 'e4'), mv('e7e5', 'b', 'e5'),
  mv('g1f3', 'w', 'Nf3'), mv('b8c6', 'b', 'Nc6')
];
// Player is black, engine is white and wins.
const WIN_C = [
  mv('e2e4', 'w', 'e4'), mv('e7e5', 'b', 'e5'),
  mv('g1f3', 'w', 'Nf3'), mv('b8c6', 'b', 'Nc6')
];

// --- empty book shape ---
{
  const b = R.emptyBook();
  const ok = b.v === 1 && R.LEVELS.every((id) => b.levels[id] && b.levels[id].games === 0 &&
    Object.keys(b.levels[id].lines).length === 0 && Object.keys(b.levels[id].openings).length === 0);
  check('emptyBook has three empty level buckets', ok, JSON.stringify(b));
  const fresh = R.resetBook();
  check('resetBook returns an independent empty book', fresh !== b && JSON.stringify(fresh) === JSON.stringify(b));
}

// --- recordGame: keys, perspective, opening ---
{
  const book = R.emptyBook();
  const r = R.recordGame(book, 'member', LOSS_A, 'b', 'l');
  const L = book.levels.member;
  check('recordGame returns a receipt with line keys and opening', !!r && r.level === 'member' && r.outcome === 'l' &&
    JSON.stringify(r.lineKeys) === JSON.stringify([
      'e2e4|e7e5', 'e2e4 e7e5 g1f3|b8c6', 'e2e4 e7e5 g1f3 b8c6 f1b5|g8f6'
    ]) && r.openingKey === 'w:e2e4', JSON.stringify(r));
  check('lines are stored from the engine perspective', L.lines['e2e4|e7e5'].l === 1 && L.lines['e2e4|e7e5'].w === 0 &&
    L.lines['e2e4 e7e5 g1f3 b8c6 f1b5|g8f6'].l === 1 && L.games === 1, JSON.stringify(L.lines));
  check('player opening is stored with SAN and colour', JSON.stringify(L.openings['w:e2e4']) === JSON.stringify({ san: 'e4', color: 'w', n: 1, w: 0, d: 0, l: 1 }), JSON.stringify(L.openings));

  const bookW = R.emptyBook();
  const rw = R.recordGame(bookW, 'master', WIN_C, 'w', 'w');
  const M = bookW.levels.master;
  check('engine as white keys its first move with an empty prefix', !!rw && rw.lineKeys[0] === '|e2e4' &&
    rw.lineKeys[1] === 'e2e4 e7e5|g1f3' && M.lines['|e2e4'].w === 1 && M.lines['e2e4 e7e5|g1f3'].w === 1, JSON.stringify(rw));
  check('player opening as black is keyed b:<uci>', rw.openingKey === 'b:e7e5' &&
    JSON.stringify(M.openings['b:e7e5']) === JSON.stringify({ san: 'e5', color: 'b', n: 1, w: 1, d: 0, l: 0 }), JSON.stringify(M.openings));
  check('levels are independent', book.levels.master.games === 0 && book.levels.rookie.games === 0 && M.games === 1);
}

// --- recordGame edge cases: nothing recorded outside the window / bad input ---
{
  const book = R.emptyBook();
  const before = JSON.stringify(book);
  const noEngine = R.recordGame(book, 'member', [mv('e7e5', 'b', 'e5'), mv('e7e6', 'b', 'e6')], 'w', 'l');
  check('game without an engine move in the window records nothing', noEngine === null && JSON.stringify(book) === before);
  // Engine's first move only at index 12 (13th ply) is outside the 12-ply window.
  const late = [];
  for (let i = 0; i < 12; i++) late.push(mv('e2e4', 'w', 'e4'));
  late.push(mv('e7e5', 'b', 'e5'));
  const lateReceipt = R.recordGame(book, 'member', late, 'b', 'l');
  check('engine move at ply 13 is outside the opening window and leaves no partial opening row', lateReceipt === null && JSON.stringify(book) === before);
  check('invalid outcome / level / empty moves are rejected', R.recordGame(book, 'member', LOSS_A, 'b', 'x') === null &&
    R.recordGame(book, 'nope', LOSS_A, 'b', 'l') === null && R.recordGame(book, 'member', [], 'b', 'l') === null &&
    R.recordGame(book, 'member', LOSS_A, 'z', 'l') === null);
}

// --- revertGame rolls a game back exactly ---
{
  const book = R.emptyBook();
  const rA = R.recordGame(book, 'member', LOSS_A, 'b', 'l');
  const afterA = JSON.stringify(book);
  const rB = R.recordGame(book, 'member', DRAW_B, 'b', 'd');
  const L = book.levels.member;
  check('second game accumulates', L.games === 2 && L.openings['w:e2e4'].n === 2 && L.openings['w:e2e4'].l === 1 && L.openings['w:e2e4'].d === 1 &&
    L.lines['e2e4|e7e5'].l === 1 && L.lines['e2e4|e7e5'].d === 1, JSON.stringify(L.openings['w:e2e4']));
  const ok = R.revertGame(book, rB);
  check('revertGame restores the previous book exactly', ok === true && JSON.stringify(book) === afterA);
  R.revertGame(book, rA);
  check('reverting the last game leaves a clean empty book', JSON.stringify(book) === JSON.stringify(R.emptyBook()), JSON.stringify(book.levels.member));
  const bad = R.revertGame(book, { level: 'nope', outcome: 'w', lineKeys: [] }) === false &&
    R.revertGame(book, null) === false && R.revertGame(book, { level: 'member', outcome: 'q', lineKeys: [] }) === false;
  check('revertGame rejects malformed receipts without changing the book', bad && JSON.stringify(book) === JSON.stringify(R.emptyBook()));
}

// --- biasDelta: clamp and rounding ---
{
  const D = R.biasDelta;
  const cases = [
    [{ w: 0, d: 0, l: 0 }, 0], [{ w: 1, d: 0, l: 0 }, 18], [{ w: 0, d: 3, l: 0 }, 15], [{ w: 0, d: 5, l: 0 }, 24],
    [{ w: 0, d: 0, l: 1 }, -45], [{ w: 1, d: 0, l: 1 }, -27], [{ w: 2, d: 0, l: 1 }, -9],
    [{ w: 1, d: 0, l: 2 }, -60], [{ w: 0, d: 0, l: 3 }, -60], [{ w: 5, d: 0, l: 0 }, 24], [null, 0]
  ];
  const bad = cases.filter(([s, want]) => D(s) !== want);
  check('biasDelta adds wins/draws, subtracts losses and clamps to [-60, +24]', bad.length === 0,
    bad.map(([s, want]) => JSON.stringify(s) + ' → ' + D(s) + ' (want ' + want + ')').join('; ') || cases.map(([s]) => D(s)).join(','));
}

// --- biasMap and lineStats ---
{
  const book = R.emptyBook();
  R.recordGame(book, 'member', LOSS_A, 'b', 'l');
  R.recordGame(book, 'member', DRAW_B, 'b', 'd');
  const map = R.biasMap(book, 'member', ['e2e4'], 1, ['e7e5', 'c7c5', 'e7e6']);
  check('biasMap returns the delta for a remembered line only', JSON.stringify(map) === JSON.stringify({ e7e5: -40 }), JSON.stringify(map));
  check('biasMap is empty for another level or a different history',
    Object.keys(R.biasMap(book, 'rookie', ['e2e4'], 1, ['e7e5'])).length === 0 &&
    Object.keys(R.biasMap(book, 'member', ['d2d4'], 1, ['d7d5', 'e7e5'])).length === 0);
  check('biasMap is empty once the opening window has passed', Object.keys(R.biasMap(book, 'member', ['e2e4'], R.OPENING_PLIES, ['e7e5'])).length === 0);
  const st = R.lineStats(book, 'member', ['e2e4'], 'e7e5');
  check('lineStats returns a copy of the record', JSON.stringify(st) === JSON.stringify({ w: 0, d: 1, l: 1 }) && R.lineStats(book, 'member', ['e2e4'], 'a7a6') === null, JSON.stringify(st));
  const bookW = R.emptyBook();
  R.recordGame(bookW, 'member', WIN_C, 'w', 'w');
  const first = R.biasMap(bookW, 'member', [], 0, ['e2e4', 'd2d4']);
  check('engine own first move can be biased positively after its wins', JSON.stringify(first) === JSON.stringify({ e2e4: 18 }), JSON.stringify(first));
}

// --- summarize: order, limit, labels, empty ---
{
  const empty = R.summarize(R.emptyBook(), 'member');
  check('summarize of an empty book', empty.games === 0 && empty.linesTracked === 0 && empty.shown.length === 0 && empty.more === 0, JSON.stringify(empty));

  const book = R.emptyBook();
  const play = (first, san, outcome, engineColor = 'b', reply = 'e7e5', replySan = 'e5') => {
    const moves = engineColor === 'b'
      ? [mv(first, 'w', san), mv(reply, 'b', replySan)]
      : [mv('e2e4', 'w', 'e4'), mv(first, 'b', san)];
    return R.recordGame(book, 'member', moves, engineColor, outcome);
  };
  play('e2e4', 'e4', 'l'); play('d2d4', 'd4', 'w'); play('e2e4', 'e4', 'l'); play('c2c4', 'c4', 'd');
  play('e2e4', 'e4', 'w'); play('d2d4', 'd4', 'w'); play('g1f3', 'Nf3', 'l');
  play('e7e5', 'e5', 'l', 'w', 'e2e4', 'e4');

  const sum = R.summarize(book, 'member', 3);
  const order = sum.shown.map((o) => o.label + ' ×' + o.n + ' ' + o.w + '/' + o.d + '/' + o.l);
  check('summarize lists the three most frequent openings', sum.games === 8 && sum.shown.length === 3 && sum.more === 2 &&
    JSON.stringify(order) === JSON.stringify(['1. e4 ×3 1/0/2', '1. d4 ×2 2/0/0', '1. Nf3 ×1 0/0/1']), JSON.stringify(order) + ' games=' + sum.games + ' more=' + sum.more);
  check('the top three are all white openings and more counts the rest', sum.shown.every((o) => o.color === 'w') && sum.more === 2);
  const all = R.summarize(book, 'member', 10);
  check('limit larger than the list shows everything including black openings', all.shown.length === 5 && all.more === 0 &&
    all.shown.some((o) => o.label === '1... e5' && o.n === 1), JSON.stringify(all.shown.map((o) => o.label)));
  check('linesTracked counts distinct engine lines', sum.linesTracked === 5 && R.summarize(book, 'rookie').games === 0, 'lines=' + sum.linesTracked);
}

// --- normalize: rejects junk, keeps valid data, survives JSON round trip ---
{
  const junk = [null, undefined, 42, 'hello', [], { levels: null }, { v: 99, levels: { member: 'x' } }];
  const allEmpty = junk.every((j) => JSON.stringify(R.normalize(j)) === JSON.stringify(R.emptyBook()));
  check('normalize turns junk into an empty book', allEmpty);

  const book = R.emptyBook();
  R.recordGame(book, 'member', LOSS_A, 'b', 'l');
  R.recordGame(book, 'master', WIN_C, 'w', 'w');
  const round = R.normalize(JSON.parse(JSON.stringify(book)));
  check('normalize keeps a valid book intact (JSON round trip)', JSON.stringify(round) === JSON.stringify(book), JSON.stringify(round.levels.member.lines));

  const dirty = {
    v: 1,
    levels: {
      member: {
        games: '7',
        lines: { 'bad key': { w: 1 }, '|e2e4': { w: -4, d: '2', l: 1.9 }, 'e2e4|zzzz': { w: 3 }, 'e2e4|e7e5': { w: 0, d: 0, l: 0 } },
        openings: { 'w:e2e4': { san: 'e4<script>', color: 'w', n: '2', w: 1, d: 0, l: 1 }, 'x:foo': { n: 1 }, 'b:e7e5': { n: 0 }, 'w:d2d4': { san: 'd4', color: 'x', n: 1, w: 1 } }
      },
      extra: { games: 99, lines: { '|e2e4': { w: 1 } } }
    }
  };
  const clean = R.normalize(dirty);
  const L = clean.levels.member;
  check('normalize drops malformed lines and openings', Object.keys(L.lines).length === 1 && JSON.stringify(L.lines['|e2e4']) === JSON.stringify({ w: 0, d: 2, l: 1 }) &&
    Object.keys(L.openings).length === 2 && L.games === 7, JSON.stringify(L));
  check('normalize sanitises opening fields', L.openings['w:e2e4'].san === 'e4<script>' && L.openings['w:e2e4'].n === 2 &&
    L.openings['w:d2d4'].color === 'w' && clean.levels.extra === undefined && clean.levels.rookie.games === 0, JSON.stringify(L.openings));
}

console.log(failed ? `\n${failed} FAILED` : '\nall repertoire checks passed');
process.exit(failed ? 1 : 0);
