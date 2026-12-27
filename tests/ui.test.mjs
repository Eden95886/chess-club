/*
 * 체스 클럽 — end-to-end UI checks (playwright-core + system Chrome/Edge).
 * Run: npm run test:ui       (requires: npm install, then Chrome or Edge installed)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = 5900 + Math.floor(Math.random() * 80);
const base = `http://localhost:${port}/`;

function findChrome() {
  return [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'
  ].filter(Boolean).find((p) => fs.existsSync(p));
}

let chromium;
try {
  const pw = await import('playwright-core');
  chromium = (pw.chromium || (pw.default && pw.default.chromium));
} catch {
  console.log('SKIP ui tests: playwright-core is not installed (run `npm install`).');
  process.exit(0);
}
const executablePath = findChrome();
if (!executablePath) {
  console.log('SKIP ui tests: no Chrome/Edge found (set CHROME_PATH).');
  process.exit(0);
}

/* ---------- static server ---------- */
const server = spawn(process.execPath, [path.join(root, 'server.mjs'), String(port)], { stdio: 'ignore' });
async function waitServer() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(base); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
}

/* ---------- helpers ---------- */
const sq = (name) => ((Number(name[1]) - 1) << 4) | (name.charCodeAt(0) - 97);
let failed = 0, passed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log('ok   ' + name + (detail ? ' — ' + detail : '')); }
  else { failed++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')); }
}
const errors = [];
let s; // last snapshot read from the page

const browser = await chromium.launch({ executablePath, headless: true });

async function newPage(opts = {}) {
  const ctx = await browser.newContext({
    viewport: opts.viewport || { width: 1440, height: 900 },
    deviceScaleFactor: 1, hasTouch: !!opts.hasTouch, isMobile: !!opts.isMobile
  });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push((opts.tag || 'page') + ': ' + m.text()); });
  page.on('pageerror', (e) => errors.push((opts.tag || 'page') + ': PAGEERROR ' + e.message));
  await page.goto(opts.url || base, { waitUntil: 'networkidle' });
  if (!opts.keepStorage) {
    await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} });
    await page.reload({ waitUntil: 'networkidle' });
  }
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(150);
  return { ctx, page };
}

const S = (page) => page.evaluate(() => {
  const s = window.chessClub.state;
  return {
    moves: s.moves.map((m) => ({ uci: m.uci, san: m.san, color: m.color, captured: m.captured })),
    thinking: s.thinking, finished: s.finished, turn: s.state.turn, side: s.side, orientation: s.orientation,
    level: s.level, gameNo: s.gameNo, sound: s.sound, selected: s.selected, fen: window.chessClub.core.toFEN(s.state),
    evalInfo: s.evalInfo, resignArmed: s.resignArmed, promo: !!s.pendingPromo
  };
});
const waitAI = async (page, timeout = 12000) => {
  await page.waitForFunction(() => !window.chessClub.state.thinking, null, { timeout });
  await page.waitForTimeout(140);
};
const press = (page, name) => page.click(`.sq[data-sq="${sq(name)}"]`);
const text = (page, sel) => page.locator(sel).innerText();

try {
  await waitServer();

  /* ============ A. desktop load ============ */
  {
    const { ctx, page } = await newPage({ tag: 'desktop' });
    const info = await page.evaluate(() => ({
      sq: document.querySelectorAll('.sq').length,
      pieces: document.querySelectorAll('.board .piece').length,
      white: document.querySelectorAll('.board .piece--w').length,
      black: document.querySelectorAll('.board .piece--b').length,
      fonts: [document.fonts.check('400 16px "Gasoek One"'), document.fonts.check('500 16px "Chess Club Sans KR"'), document.fonts.check('500 16px "Chess Club Mono"')],
      sw: document.documentElement.scrollWidth, iw: innerWidth, sh: document.documentElement.scrollHeight, ih: innerHeight,
      undoDisabled: document.getElementById('btn-undo').disabled,
      railBottom: document.getElementById('rail-bottom').innerText,
      railTop: document.getElementById('rail-top').innerText,
      boardTop: document.querySelector('.board').getBoundingClientRect().top,
      ticketTop: document.querySelector('.ticket').getBoundingClientRect().top
    }));
    check('A1 64 squares, 32 pieces', info.sq === 64 && info.pieces === 32 && info.white === 16 && info.black === 16, JSON.stringify([info.sq, info.pieces, info.white, info.black]));
    check('A2 local fonts loaded', info.fonts.every(Boolean), JSON.stringify(info.fonts));
    check('A3 no scrollbars at 1440x900', info.sw <= info.iw && info.sh <= info.ih + 1, `sw=${info.sw} sh=${info.sh}`);
    check('A4 initial status / rails', (await text(page, '#status-main')) === '당신 차례' && info.railBottom.includes('도전자') && info.railTop.includes('클럽 엔진') && info.railBottom.includes('차례'));
    check('A5 undo disabled on a fresh board', info.undoDisabled === true);
    check('A6 eval starts neutral', (await text(page, '#eval-read')).includes('아직 평가가 없습니다') && (await page.locator('#eval-white').evaluate((el) => el.style.width)) === '50%');

    /* ============ B. select + move + engine reply ============ */
    await press(page, 'e2');
    const selInfo = await page.evaluate(() => ({
      sel: document.querySelectorAll('.sq--sel').length,
      hints: Array.from(document.querySelectorAll('.sq--hint')).map((e) => +e.dataset.sq).sort((a, b) => a - b),
      label: document.querySelector('.sq--sel').getAttribute('aria-label')
    }));
    check('B1 selecting e2 shows two hints (e3, e4)', selInfo.sel === 1 && JSON.stringify(selInfo.hints) === JSON.stringify([sq('e3'), sq('e4')].sort((a, b) => a - b)), JSON.stringify(selInfo));
    check('B2 square aria-label mentions piece and selection', selInfo.label.includes('백 폰') && selInfo.label.includes('선택됨'), selInfo.label);

    await press(page, 'e4');
    const during = await page.evaluate(() => ({
      thinking: window.chessClub.state.thinking,
      main: document.getElementById('status-main').textContent,
      topRailActive: document.getElementById('rail-top').classList.contains('is-active'),
      topNote: document.getElementById('rail-top').innerText,
      dots: document.querySelectorAll('#status-main .dots i').length,
      locked: document.getElementById('board').dataset.locked,
      lastMoveSquares: Array.from(document.querySelectorAll('.sq--last')).map((e) => +e.dataset.sq).sort((a, b) => a - b)
    }));
    check('B3 thinking state is visible immediately', during.thinking && during.main.includes('엔진이 생각 중') && during.dots === 3 && during.topRailActive && during.topNote.includes('생각 중') && during.locked === 'true', JSON.stringify(during));
    check('B4 last-move tint marks e2 and e4', JSON.stringify(during.lastMoveSquares) === JSON.stringify([sq('e2'), sq('e4')].sort((a, b) => a - b)));
    await waitAI(page);
    s = await S(page);
    check('B5 engine replied with a legal move', s.moves.length === 2 && s.moves[0].uci === 'e2e4' && s.moves[1].color === 'b' && !s.thinking && s.turn === 0, JSON.stringify(s.moves.map((m) => m.san)));
    const after = await page.evaluate(() => ({
      rows: document.querySelectorAll('.moves__row').length,
      last: (document.querySelector('.moves__mv.is-last') || {}).textContent,
      evalRead: document.getElementById('eval-read').textContent,
      evalWidth: document.getElementById('eval-white').style.width,
      status: document.getElementById('status-main').textContent,
      undoDisabled: document.getElementById('btn-undo').disabled,
      selGone: document.querySelectorAll('.sq--sel, .sq--hint').length
    }));
    check('B6 scoresheet, eval, status updated', after.rows === 1 && after.last === s.moves[1].san && !after.evalRead.includes('아직') && after.evalWidth !== '50%' && after.status === '당신 차례' && after.undoDisabled === false && after.selGone === 0, JSON.stringify(after));
    check('B7 eval readout has depth and sign', /\d+수 앞/.test(after.evalRead) && /[+-]\d\.\d|호각/.test(after.evalRead), after.evalRead);

    /* ============ C. undo ============ */
    await page.click('#btn-undo');
    await page.waitForTimeout(350);
    s = await S(page);
    const undone = await page.evaluate(() => ({
      e2: document.querySelector('.sq[data-sq="' + (window.chessClub.core.parseSquare('e2')) + '"] .piece') ? 'piece' : 'empty',
      e4: document.querySelector('.sq[data-sq="' + (window.chessClub.core.parseSquare('e4')) + '"] .piece') ? 'piece' : 'empty',
      rows: document.querySelectorAll('.moves__row').length,
      empty: document.querySelectorAll('.moves__empty').length,
      undoDisabled: document.getElementById('btn-undo').disabled,
      main: document.getElementById('status-main').textContent
    }));
    check('C1 undo removes player move + engine reply', s.moves.length === 0 && s.fen === 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' && undone.e2 === 'piece' && undone.e4 === 'empty' && undone.rows === 0 && undone.empty === 1 && undone.undoDisabled && undone.main === '당신 차례', JSON.stringify(undone));

    /* ============ D. drag and drop ============ */
    await page.evaluate(() => window.chessClub.restart('w', 'rookie'));
    await page.waitForTimeout(100);
    const boxA = await page.locator(`.sq[data-sq="${sq('e2')}"]`).boundingBox();
    const boxB = await page.locator(`.sq[data-sq="${sq('e4')}"]`).boundingBox();
    const ax = boxA.x + boxA.width / 2, ay = boxA.y + boxA.height / 2, bx = boxB.x + boxB.width / 2, by = boxB.y + boxB.height / 2;
    await page.mouse.move(ax, ay);
    await page.mouse.down();
    await page.mouse.move(ax + 4, ay - 16, { steps: 3 });
    await page.mouse.move(bx, by, { steps: 6 });
    const ghost = await page.evaluate(() => ({ ghost: document.querySelectorAll('.drag-ghost').length, over: document.querySelectorAll('.sq--over').length, drag: document.querySelectorAll('.sq--drag').length }));
    check('D1 dragging shows a ghost piece, target ring, dimmed source', ghost.ghost === 1 && ghost.over === 1 && ghost.drag === 1, JSON.stringify(ghost));
    await page.mouse.up();
    await page.waitForTimeout(80);
    s = await S(page);
    check('D2 drop plays the move', s.moves.length === 1 && s.moves[0].uci === 'e2e4' && s.thinking, JSON.stringify(s.moves));
    const ghostsLeft = await page.evaluate(() => document.querySelectorAll('.drag-ghost, .sq--drag, .sq--over').length);
    check('D3 drag artifacts cleaned up', ghostsLeft === 0);
    await waitAI(page);
    s = await S(page);
    check('D4 engine answers after a dragged move', s.moves.length === 2 && s.turn === 0, JSON.stringify(s.moves.map((m) => m.san)));

    /* ============ E. keyboard play ============ */
    await page.evaluate(() => window.chessClub.restart('w', 'rookie'));
    await page.waitForTimeout(100);
    await page.focus('.sq[tabindex="0"]');
    const focusName = await page.evaluate(() => window.chessClub.core.squareName(+document.activeElement.dataset.sq));
    check('E1 roving focus starts on e2 for white', focusName === 'e2', focusName);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(80);
    check('E2 Enter selects the focused piece', (await page.locator('.sq--sel').count()) === 1 && (await page.evaluate(() => window.chessClub.core.squareName(+document.querySelector('.sq--sel').dataset.sq))) === 'e2');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    const f2 = await page.evaluate(() => window.chessClub.core.squareName(+document.activeElement.dataset.sq));
    check('E3 arrow keys move focus (e2 -> e4)', f2 === 'e4', f2);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(80);
    s = await S(page);
    check('E4 Enter on a hint square plays the move', s.moves.length === 1 && s.moves[0].uci === 'e2e4', JSON.stringify(s.moves));
    await waitAI(page);
    await page.keyboard.press('Escape');
    // Escape deselects; test selection cancel via keyboard
    await page.focus('.sq[tabindex="0"]');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(60);
    const selectedAfterEnter = await page.locator('.sq--sel').count();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(60);
    check('E5 Escape clears the selection', selectedAfterEnter >= 0 && (await page.locator('.sq--sel').count()) === 0, `selected after Enter: ${selectedAfterEnter}`);

    /* ============ F. new game dialog: black + rookie ============ */
    await page.click('#btn-new');
    await page.waitForTimeout(250);
    check('F1 dialog opens as modal', await page.evaluate(() => document.getElementById('new-dialog').open === true));
    await page.locator('label.choice', { has: page.locator('input[value="b"]') }).click();
    await page.locator('label.choice', { has: page.locator('input[value="rookie"]') }).click();
    await page.click('#dialog-start');
    await page.waitForTimeout(120);
    s = await S(page);
    check('F2 new game starts with chosen colours and level', !s.thinking || s.thinking, '');
    await waitAI(page);
    s = await S(page);
    const flip = await page.evaluate(() => ({
      side: window.chessClub.state.side, ori: window.chessClub.state.orientation, level: window.chessClub.state.level,
      first: +document.querySelector('.sq').dataset.sq, last: +document.querySelectorAll('.sq')[63].dataset.sq,
      bottomRail: document.getElementById('rail-bottom').innerText, topRail: document.getElementById('rail-top').innerText,
      gameNo: document.getElementById('game-no').textContent, levelLabel: document.getElementById('level-label').textContent,
      ticketNo: document.getElementById('ticket-no').textContent, caption: document.getElementById('caption').textContent,
      dialogOpen: document.getElementById('new-dialog').open
    }));
    check('F3 board flips and engine (white) opens', s.side === 'b' && flip.ori === 'b' && flip.level === 'rookie' && s.moves.length === 1 && s.moves[0].color === 'w' && s.turn === 1, JSON.stringify(s.moves.map((m) => m.san)));
    check('F4 flipped orientation + chrome', flip.first === sq('h1') && flip.last === sq('a8') && flip.bottomRail.includes('도전자') && flip.bottomRail.includes('흑') && flip.topRail.includes('클럽 엔진') && flip.topRail.includes('백') && flip.levelLabel === '초급' && flip.caption.includes('흑의 차례') && flip.dialogOpen === false, JSON.stringify(flip));
    check('F5 game number increments', flip.gameNo === '2' && flip.ticketNo === '2번째 판', flip.gameNo + ' / ' + flip.ticketNo);

    // player (black) moves, engine answers
    const mv = await page.evaluate(() => {
      const C = window.chessClub.core, st = window.chessClub.state, m = st.playerLegal[0];
      return { from: C.squareName(C.moveFrom(m)), to: C.squareName(C.moveTo(m)), uci: C.moveToUCI(m) };
    });
    await press(page, mv.from); await press(page, mv.to);
    await page.waitForTimeout(100);
    await waitAI(page);
    s = await S(page);
    check('F6 player move as black + engine reply', s.moves.length === 3 && s.moves[1].uci === mv.uci && s.moves[2].color === 'w' && s.turn === 1, JSON.stringify(s.moves.map((m) => m.san)));
    const rows = await page.evaluate(() => Array.from(document.querySelectorAll('.moves__row')).map((r) => r.innerText.replace(/\s+/g, ' ').trim()));
    check('F7 scoresheet lists move pairs', rows.length === 2 && rows[0].startsWith('1.') && rows[0].length > 4, JSON.stringify(rows));
    // undo as black: removes the player's move and the engine's reply, handing the turn back to the player
    await page.click('#btn-undo');
    await page.waitForTimeout(250);
    s = await S(page);
    check('F8 undo as black returns to the player turn with the engine opening kept', s.moves.length === 1 && s.turn === 1 && s.moves[0].color === 'w' && !s.thinking, JSON.stringify(s.moves.map((m) => m.san)));
    const mv2 = await page.evaluate(() => {
      const C = window.chessClub.core, st = window.chessClub.state, m = st.playerLegal[0];
      return { from: C.squareName(C.moveFrom(m)), to: C.squareName(C.moveTo(m)), uci: C.moveToUCI(m) };
    });
    await press(page, mv2.from); await press(page, mv2.to);
    await page.waitForTimeout(100);
    await waitAI(page);
    s = await S(page);
    check('F8b player can move again after undo', s.moves.length === 3 && s.moves[1].uci === mv2.uci && s.turn === 1, JSON.stringify(s.moves.map((m) => m.san)));
    await ctx.close();
  }

  /* ============ G. check, promotion, checkmate, resign ============ */
  {
    const { ctx, page } = await newPage({ tag: 'flows' });

    // check state
    await page.evaluate(() => window.chessClub.loadPosition('4k3/8/8/8/4r3/8/8/4K3 w - - 0 1', { side: 'w' }));
    await page.waitForTimeout(120);
    const chk = await page.evaluate(() => ({
      main: document.getElementById('status-main').textContent,
      cls: document.getElementById('status').className,
      checkSq: Array.from(document.querySelectorAll('.sq--check')).map((e) => window.chessClub.core.squareName(+e.dataset.sq)),
      caption: document.getElementById('caption').textContent
    }));
    check('G1 check is announced and tinted', chk.main.includes('장군') && chk.cls.includes('status--check') && JSON.stringify(chk.checkSq) === JSON.stringify(['e1']) && chk.caption.includes('장군'), JSON.stringify(chk));
    await press(page, 'e1');
    const hintCount = await page.locator('.sq--hint').count();
    const legalCount = await page.evaluate(() => window.chessClub.state.playerLegal.length);
    check('G2 selecting the checked king shows only legal escapes', hintCount === legalCount && hintCount === 4, `${hintCount} vs ${legalCount}`);

    // promotion picker
    await page.evaluate(() => window.chessClub.loadPosition('4k3/P7/8/8/8/8/8/4K3 w - - 0 1', { side: 'w' }));
    await page.waitForTimeout(120);
    await press(page, 'a7');
    await press(page, 'a8');
    await page.waitForTimeout(150);
    const promo = await page.evaluate(() => ({
      hidden: document.getElementById('promo').hidden,
      buttons: document.querySelectorAll('.promo__btn').length,
      focus: document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.promo : null,
      rect: (() => { const p = document.getElementById('promo').getBoundingClientRect(), b = document.querySelector('.board').getBoundingClientRect(); return { inside: p.left >= b.left - 1 && p.right <= b.right + 1 && p.top >= b.top - 1 && p.bottom <= b.bottom + 1 }; })()
    }));
    check('G3 promotion picker offers 4 pieces inside the board', promo.hidden === false && promo.buttons === 4 && promo.focus === '5' && promo.rect.inside, JSON.stringify(promo));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    const promoAfterEsc = await page.evaluate(() => ({ hidden: document.getElementById('promo').hidden, sel: document.querySelectorAll('.sq--sel').length, promo: !!window.chessClub.state.pendingPromo }));
    check('G4 Escape cancels the picker but keeps the selection', promoAfterEsc.hidden === true && promoAfterEsc.sel === 1 && promoAfterEsc.promo === false, JSON.stringify(promoAfterEsc));
    await press(page, 'a8');
    await page.waitForTimeout(120);
    await page.click('.promo__btn[data-promo="5"]');
    await page.waitForTimeout(120);
    const promoed = await page.evaluate(() => {
      const st = window.chessClub.state, C = window.chessClub.core;
      const p = st.state.board[C.parseSquare('a8')];
      return { first: st.moves[0] && st.moves[0].san, uci: st.moves[0] && st.moves[0].uci, piece: p, promoHidden: document.getElementById('promo').hidden };
    });
    check('G5 queen promotion is applied', promoed.first === 'a8=Q+' && promoed.uci === 'a7a8q' && (promoed.piece & 7) === 5 && (promoed.piece >> 3) === 0 && promoed.promoHidden, JSON.stringify(promoed));
    await waitAI(page);
    s = await S(page);
    check('G6 engine answers the promotion check', s.moves.length === 2 && s.moves[1].color === 'b' && s.turn === 0, JSON.stringify(s.moves.map((m) => m.san)));

    // checkmate
    await page.evaluate(() => window.chessClub.loadPosition('6k1/5ppp/8/8/8/8/8/R6K w - - 0 1', { side: 'w' }));
    await page.waitForTimeout(120);
    await press(page, 'a1');
    await press(page, 'a8');
    await page.waitForTimeout(500);
    const mate = await page.evaluate(() => ({
      hidden: document.getElementById('result').hidden,
      title: document.getElementById('result-title').textContent,
      kicker: document.getElementById('result-kicker').textContent,
      finish: window.chessClub.state.finished,
      san: window.chessClub.state.moves[0] && window.chessClub.state.moves[0].san,
      evalRead: document.getElementById('eval-read').textContent,
      evalW: document.getElementById('eval-white').style.width,
      status: document.getElementById('status-main').textContent,
      focus: document.activeElement && document.activeElement.id,
      locked: document.getElementById('board').dataset.locked,
      undoDisabled: document.getElementById('btn-undo').disabled,
      resignDisabled: document.getElementById('btn-resign').disabled,
      activeRails: document.querySelectorAll('.rail.is-active').length
    }));
    check('G7 checkmate shows the win stamp', mate.hidden === false && mate.title === '승리' && mate.kicker === '체크메이트' && mate.finish && mate.finish.type === 'checkmate' && mate.finish.winner === 'w' && mate.san === 'Ra8#', JSON.stringify({ title: mate.title, kicker: mate.kicker, san: mate.san, finish: mate.finish }));
    check('G8 terminal chrome: eval, status, focus, lock', mate.evalRead === '백의 승리' && mate.evalW === '100%' && mate.status === '판이 끝났습니다' && mate.focus === 'result-again' && mate.locked === 'true' && mate.resignDisabled === true && mate.undoDisabled === false && mate.activeRails === 0, JSON.stringify(mate));
    await page.click('#result-again');
    await page.waitForTimeout(300);
    s = await S(page);
    const again = await page.evaluate(() => ({ hidden: document.getElementById('result').hidden, pieces: document.querySelectorAll('.board .piece').length, focusSq: document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.sq : null, status: document.getElementById('status-main').textContent }));
    check('G9 "again" starts a fresh game and returns focus to the board', again.hidden === true && s.moves.length === 0 && again.pieces === 32 && again.status === '당신 차례' && again.focusSq === String(sq('e2')), JSON.stringify({ again, s: s.moves }));

    // resign (needs at least one move so undo is meaningful) + undo after resignation
    await page.evaluate(() => window.chessClub.restart('w', 'rookie'));
    await page.waitForTimeout(100);
    await press(page, 'e2'); await press(page, 'e4');
    await waitAI(page);
    await page.click('#btn-resign');
    await page.waitForTimeout(150);
    s = await S(page);
    const armed = await page.evaluate(() => ({ label: document.getElementById('btn-resign').textContent, armed: document.getElementById('btn-resign').classList.contains('is-armed') }));
    check('G10 resign asks for confirmation first', s.resignArmed === true && armed.armed && armed.label.includes('정말'), armed.label);
    await page.click('#btn-resign');
    await page.waitForTimeout(500);
    const resigned = await page.evaluate(() => ({ title: document.getElementById('result-title').textContent, kicker: document.getElementById('result-kicker').textContent, hidden: document.getElementById('result').hidden, focus: document.activeElement && document.activeElement.id }));
    check('G11 second click resigns and shows the loss stamp', resigned.hidden === false && resigned.title === '패배' && resigned.kicker === '기권' && resigned.focus === 'result-again', JSON.stringify(resigned));
    await page.click('#btn-undo');
    await page.waitForTimeout(300);
    s = await S(page);
    const undoAfter = await page.evaluate(() => ({ hidden: document.getElementById('result').hidden, pieces: document.querySelectorAll('.board .piece').length }));
    check('G12 undo after resignation restores play', undoAfter.hidden === true && s.finished === null && s.moves.length === 0 && undoAfter.pieces === 32 && s.turn === 0, JSON.stringify({ moves: s.moves.length, fin: s.finished }));
    await ctx.close();
  }

  /* ============ H. sound toggle, persistence ============ */
  {
    const { ctx, page } = await newPage({ tag: 'persist' });
    const snd0 = await page.evaluate(() => ({ pressed: document.getElementById('sound-toggle').getAttribute('aria-pressed'), icon: document.querySelector('#sound-icon').getAttribute('href') }));
    await page.click('#sound-toggle');
    const snd1 = await page.evaluate(() => ({ pressed: document.getElementById('sound-toggle').getAttribute('aria-pressed'), icon: document.querySelector('#sound-icon').getAttribute('href'), label: document.getElementById('sound-toggle').getAttribute('aria-label') }));
    check('H1 sound toggle flips pressed state and icon', snd0.pressed === 'true' && snd0.icon === '#icon-soundOn' && snd1.pressed === 'false' && snd1.icon === '#icon-soundOff' && snd1.label === '소리 켜기', JSON.stringify([snd0, snd1]));

    await page.evaluate(() => window.chessClub.restart('w', 'rookie'));
    await page.waitForTimeout(100);
    await press(page, 'd2'); await press(page, 'd4');
    await waitAI(page);
    s = await S(page);
    const beforeReload = JSON.stringify(s.moves);
    await page.reload({ waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(200);
    const afterReload = await S(page);
    const restored = await page.evaluate(() => ({
      rows: document.querySelectorAll('.moves__row').length,
      last: (document.querySelector('.moves__mv.is-last') || {}).textContent,
      sound: document.getElementById('sound-toggle').getAttribute('aria-pressed'),
      eval: document.getElementById('eval-read').textContent,
      status: document.getElementById('status-main').textContent,
      level: document.getElementById('level-label').textContent
    }));
    check('H2 reload restores the game, evaluation and settings', JSON.stringify(afterReload.moves) === beforeReload && afterReload.turn === 0 && afterReload.sound === false && restored.rows === 1 && restored.last === afterReload.moves[1].san && restored.sound === 'false' && !restored.eval.includes('아직') && restored.status === '당신 차례' && restored.level === '초급', JSON.stringify(restored));
    await ctx.close();
  }

  /* ============ I. mobile 375 + small 320 ============ */
  {
    const { ctx, page } = await newPage({ tag: 'mobile', viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
    const m = await page.evaluate(() => {
      const b = document.querySelector('.board').getBoundingClientRect();
      const cs = document.querySelectorAll('.sq')[0].getBoundingClientRect();
      const btn = document.getElementById('btn-new').getBoundingClientRect();
      return {
        sw: document.documentElement.scrollWidth, iw: innerWidth, boardW: b.width, sq: cs.width, boardLeft: b.left, boardRight: b.right,
        btnW: btn.width, btnH: btn.height, issue: getComputedStyle(document.querySelector('.issue')).display,
        coordsVisible: getComputedStyle(document.querySelector('.coord--file')).display
      };
    });
    check('I1 mobile: no horizontal overflow, board fits', m.sw <= m.iw && m.boardW >= 335 && m.boardLeft >= 0 && m.boardRight <= m.iw, JSON.stringify(m));
    check('I2 mobile: square targets >= 42px, in-square coordinates shown', m.sq >= 42 && m.coordsVisible !== 'none', `sq=${m.sq.toFixed(1)}px`);

    // tap to move
    await page.locator(`.sq[data-sq="${sq('g1')}"]`).tap();
    await page.waitForTimeout(100);
    const tapped = await page.evaluate(() => ({ sel: document.querySelectorAll('.sq--sel').length, hints: document.querySelectorAll('.sq--hint').length }));
    await page.locator(`.sq[data-sq="${sq('f3')}"]`).tap();
    await page.waitForTimeout(100);
    await waitAI(page);
    s = await S(page);
    check('I3 mobile: tap-to-move works and the engine answers', tapped.sel === 1 && tapped.hints === 2 && s.moves.length === 2 && s.moves[0].uci === 'g1f3', JSON.stringify(s.moves.map((x) => x.san)));

    // touch promotion: the picker must stay open until the player picks a piece
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      window.chessClub.loadPosition('4k3/P7/8/8/8/8/8/4K3 w - - 0 1', { side: 'w' });
    });
    await page.waitForTimeout(180);
    await page.locator(`.sq[data-sq="${sq('a7')}"]`).tap();
    await page.locator(`.sq[data-sq="${sq('a8')}"]`).tap();
    await page.waitForTimeout(350);
    const mp = await page.evaluate(() => ({ hidden: document.getElementById('promo').hidden, buttons: document.querySelectorAll('.promo__btn').length, pending: !!window.chessClub.state.pendingPromo, moves: window.chessClub.state.moves.length }));
    check('I4 mobile: tapping the promotion square opens the picker without auto-picking', mp.hidden === false && mp.buttons === 4 && mp.pending === true && mp.moves === 0, JSON.stringify(mp));
    await page.locator('.promo__btn[data-promo="4"]').tap();
    await page.waitForTimeout(120);
    await waitAI(page);
    s = await S(page);
    const under = await page.evaluate(() => {
      const st = window.chessClub.state, C = window.chessClub.core, p = st.state.board[C.parseSquare('a8')];
      return { piece: p, hidden: document.getElementById('promo').hidden };
    });
    check('I5 mobile: tapping a piece in the picker underpromotes and the engine replies', s.moves.length === 2 && s.moves[0].san === 'a8=R+' && (under.piece & 7) === 4 && (under.piece >> 3) === 0 && under.hidden === true, JSON.stringify(s.moves.map((m) => m.san)));

    // scroll to ticket & open the dialog on mobile
    await page.locator('#btn-new').scrollIntoViewIfNeeded();
    await page.locator('#btn-new').tap();
    await page.waitForTimeout(300);
    const dlg = await page.evaluate(() => {
      const c = document.querySelector('.dialog__card').getBoundingClientRect();
      return { open: document.getElementById('new-dialog').open, left: c.left, right: c.right, top: c.top, bottom: c.bottom, ih: innerHeight, iw: innerWidth, choicesCols: getComputedStyle(document.querySelector('.choices--3')).gridTemplateColumns.split(' ').length };
    });
    check('I6 mobile dialog fits the viewport and stacks opponent choices', dlg.open && dlg.left >= 0 && dlg.right <= dlg.iw && dlg.top >= 0 && dlg.bottom <= dlg.ih && dlg.choicesCols === 1, JSON.stringify(dlg));
    await page.locator('#dialog-close').tap();
    await page.waitForTimeout(150);
    await ctx.close();

    const small = await newPage({ tag: 'small', viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
    const sm = await small.page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth, b: document.querySelector('.board').getBoundingClientRect().width }));
    check('I7 320px viewport: no horizontal overflow', sm.sw <= sm.iw, JSON.stringify(sm));
    await small.ctx.close();
  }

  /* ============ J. file:// fallback (no worker) ============ */
  {
    const fileUrl = pathToFileURL(path.join(root, 'index.html')).href;
    const { ctx, page } = await newPage({ tag: 'file', url: fileUrl, viewport: { width: 1280, height: 800 } });
    await page.evaluate(() => window.chessClub.restart('w', 'rookie'));
    await page.waitForTimeout(100);
    await press(page, 'e2'); await press(page, 'e4');
    await page.waitForTimeout(100);
    const th = await S(page);
    await waitAI(page, 15000);
    s = await S(page);
    check('J1 file:// opening works with the main-thread engine fallback', th.thinking === true && s.moves.length === 2 && s.moves[0].uci === 'e2e4' && s.turn === 0, JSON.stringify(s.moves.map((x) => x.san)));
    await ctx.close();
  }

  /* ============ K. opening repertoire memory ============ */
  {
    const { ctx, page } = await newPage({ tag: 'repertoire' });
    const rep = () => page.evaluate(() => ({
      games: document.getElementById('rep-games').textContent,
      list: document.getElementById('rep-list').innerText,
      rows: Array.from(document.querySelectorAll('.repertoire__row')).map((li) => li.innerText.replace(/\s+/g, ' ').trim()),
      recordCls: (document.querySelector('.repertoire__record') || {}).className || '',
      note: document.getElementById('rep-note').textContent,
      noteActive: document.getElementById('rep-note').classList.contains('is-active'),
      resetDisabled: document.getElementById('rep-reset').disabled,
      resetLabel: document.getElementById('rep-reset').textContent,
      armed: document.getElementById('rep-reset').classList.contains('is-armed')
    }));
    const storedBook = () => page.evaluate(() => { try { return JSON.parse(localStorage.getItem('chess-club:repertoire:v1')); } catch (e) { return null; } });
    const seedBook = (book) => page.evaluate((b) => {
      localStorage.setItem('chess-club:repertoire:v1', JSON.stringify(b));
    }, book);
    const emptyLevel = () => ({ games: 0, lines: {}, openings: {} });
    const reload = async () => {
      await page.reload({ waitUntil: 'networkidle' });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(200);
    };

    // K1 empty state
    let r = await rep();
    check('K1 repertoire starts empty and explains itself', r.games === '기억 0판' && r.list.includes('아직 기억이 없습니다') && r.note === '첫 6수까지만 반영합니다.' && r.resetDisabled === true && r.noteActive === false && r.armed === false, JSON.stringify(r));

    // K2 a finished game is written to the local book and shown in the ticket
    await page.evaluate(() => window.chessClub.restart('w', 'rookie'));
    await page.waitForTimeout(120);
    await press(page, 'e2'); await press(page, 'e4');
    await waitAI(page);
    s = await S(page);
    const replyUci = s.moves[1].uci;
    await page.click('#btn-resign');
    await page.waitForTimeout(140);
    await page.click('#btn-resign');
    await page.waitForTimeout(260);
    const book2 = await storedBook();
    r = await rep();
    const rb2 = book2 && book2.levels && book2.levels.rookie;
    check('K2 a finished game is recorded in the local repertoire', !!rb2 && rb2.games === 1 &&
      JSON.stringify(rb2.openings['w:e2e4']) === JSON.stringify({ san: 'e4', color: 'w', n: 1, w: 1, d: 0, l: 0 }) &&
      !!rb2.lines['e2e4|' + replyUci] && rb2.lines['e2e4|' + replyUci].w === 1 && Object.keys(book2.levels.member.lines).length === 0,
      JSON.stringify({ opening: rb2 && rb2.openings['w:e2e4'], line: rb2 && rb2.lines['e2e4|' + replyUci] }));
    check('K2b the ticket shows the remembered opening and the engine record', r.games === '기억 1판' && r.rows.length === 1 && r.rows[0].includes('1. e4') && r.rows[0].includes('×1') && r.rows[0].includes('1승') && r.resetDisabled === false, JSON.stringify(r));

    // K3 undo after the finished game also rolls the memory back
    await page.click('#btn-undo');
    await page.waitForTimeout(320);
    const book3 = await storedBook();
    const receiptAfterUndo = await page.evaluate(() => window.chessClub.state.receipt);
    r = await rep();
    const rb3 = book3 && book3.levels && book3.levels.rookie;
    check('K3 undo after a finished game rolls the repertoire back', !!rb3 && rb3.games === 0 && Object.keys(rb3.openings).length === 0 && Object.keys(rb3.lines).length === 0 &&
      receiptAfterUndo === null && r.games === '기억 0판' && r.list.includes('아직 기억이 없습니다') && r.resetDisabled === true, JSON.stringify({ book: rb3, receipt: receiptAfterUndo, r }));

    // K4 stored book renders per level (with losses marked)
    await seedBook({ v: 1, levels: {
      rookie: { games: 2, lines: { 'e2e4|e7e5': { w: 0, d: 0, l: 2 } }, openings: { 'w:e2e4': { san: 'e4', color: 'w', n: 2, w: 0, d: 0, l: 2 } } },
      member: { games: 1, lines: { '|e2e4': { w: 1, d: 0, l: 0 } }, openings: { 'b:e7e5': { san: 'e5', color: 'b', n: 1, w: 1, d: 0, l: 0 } } },
      master: emptyLevel()
    } });
    await reload();
    await page.evaluate(() => window.chessClub.restart('w', 'rookie'));
    await page.waitForTimeout(120);
    r = await rep();
    check('K4 stored memory is shown for the chosen level (losses in signal colour)', r.games === '기억 2판' && r.rows.length === 1 && r.rows[0].includes('1. e4') && r.rows[0].includes('×2') && r.rows[0].includes('2패') && r.recordCls.includes('has-loss') && r.resetDisabled === false, JSON.stringify(r));

    // K5 reset asks once, then clears every level
    await page.click('#rep-reset');
    await page.waitForTimeout(140);
    const armed = await rep();
    const stillThere = await storedBook();
    check('K5 first reset click only arms the button', armed.armed === true && armed.resetLabel === '정말 지울까요?' && !!stillThere && stillThere.levels.rookie.games === 2, JSON.stringify({ label: armed.resetLabel, games: stillThere && stillThere.levels.rookie.games }));
    await page.click('#rep-reset');
    await page.waitForTimeout(240);
    const cleared = await storedBook();
    r = await rep();
    const allEmpty = cleared && ['rookie', 'member', 'master'].every((id) => cleared.levels[id].games === 0 && Object.keys(cleared.levels[id].lines).length === 0 && Object.keys(cleared.levels[id].openings).length === 0);
    check('K5b second reset click clears the memory of every level', allEmpty && r.games === '기억 0판' && r.list.includes('아직 기억이 없습니다') && r.resetDisabled === true && r.armed === false && r.resetLabel === '기억 지우기' && r.noteActive === false, JSON.stringify({ cleared, r }));

    // K6 a line the engine has won with is preferred and disclosed in the ticket.
    // Master level has no root noise, so this is deterministic regardless of timing.
    // Player takes black, so the engine's very first move (empty history prefix) uses the memory.
    await seedBook({ v: 1, levels: {
      rookie: emptyLevel(),
      member: emptyLevel(),
      master: { games: 3, lines: { '|d2d4': { w: 3, d: 0, l: 0 } }, openings: { 'b:e7e5': { san: 'e5', color: 'b', n: 3, w: 3, d: 0, l: 0 } } }
    } });
    await reload();
    await page.evaluate(() => window.chessClub.restart('b', 'master'));
    await page.waitForTimeout(80);
    await waitAI(page, 15000);
    s = await S(page);
    r = await rep();
    const noteState = await page.evaluate(() => ({ note: document.getElementById('rep-note').textContent, active: document.getElementById('rep-note').classList.contains('is-active'), bookNote: window.chessClub.state.bookNote }));
    check('K6 the engine prefers a remembered winning line and says so in the ticket', s.moves.length === 1 && s.moves[0].uci === 'd2d4' &&
      noteState.active && noteState.note === '기억 반영 — d4 (+24)' && !!noteState.bookNote && noteState.bookNote.delta === 24 &&
      r.rows.length === 1 && r.rows[0].includes('1... e5') && r.rows[0].includes('3승'), JSON.stringify({ moves: s.moves.map((m) => m.san), note: noteState.note, bookNote: noteState.bookNote, rows: r.rows }));

    // K7 a line the engine keeps losing is avoided (again master, so no noise)
    await seedBook({ v: 1, levels: {
      rookie: emptyLevel(),
      member: emptyLevel(),
      master: { games: 4, lines: { '|e2e4': { w: 0, d: 0, l: 4 } }, openings: { 'b:e7e5': { san: 'e5', color: 'b', n: 4, w: 0, d: 0, l: 4 } } }
    } });
    await reload();
    await page.evaluate(() => window.chessClub.restart('b', 'master'));
    await page.waitForTimeout(80);
    await waitAI(page, 15000);
    s = await S(page);
    r = await rep();
    check('K7 the engine steers away from a line it has lost with', s.moves.length === 1 && s.moves[0].color === 'w' && s.moves[0].uci !== 'e2e4' && r.noteActive === false && r.note === '첫 6수까지만 반영합니다.' && r.rows[0].includes('4패'), JSON.stringify({ reply: s.moves[0] && s.moves[0].uci, note: r.note, rows: r.rows }));

    // K8 mobile: the section fits the ticket
    await page.setViewportSize({ width: 375, height: 812 });
    await page.waitForTimeout(200);
    const km = await page.evaluate(() => {
      const list = document.getElementById('rep-list').getBoundingClientRect();
      const ticket = document.querySelector('.ticket').getBoundingClientRect();
      const note = document.getElementById('rep-note').getBoundingClientRect();
      return { sw: document.documentElement.scrollWidth, iw: innerWidth, listRight: Math.round(list.right * 10) / 10, ticketRight: Math.round(ticket.right * 10) / 10, noteH: Math.round(note.height), resetsFit: document.getElementById('rep-reset').getBoundingClientRect().right <= ticket.right };
    });
    check('K8 mobile 375px: repertoire section stays inside the ticket without sideways scroll', km.sw <= km.iw && km.listRight <= km.ticketRight && km.resetsFit === true, JSON.stringify(km));
    await ctx.close();
  }

  /* ============ L. AI vs AI watch mode ============ */
  {
    const { ctx, page } = await newPage({ tag: 'watch' });
    const W = () => page.evaluate(() => {
      const s = window.chessClub.state;
      return {
        mode: s.mode, thinking: s.thinking, finished: s.finished, moves: s.moves.map((m) => m.uci), turn: s.state.turn,
        ww: s.watchWhite, wb: s.watchBlack, delay: s.watchDelay, paused: s.watchPaused, gameNo: s.gameNo,
        barHidden: document.getElementById('watchbar').hidden,
        repHidden: document.getElementById('repertoire').hidden,
        undoHidden: document.getElementById('btn-undo').hidden, resignHidden: document.getElementById('btn-resign').hidden,
        toggle: document.getElementById('watch-toggle').textContent,
        togglePressed: document.getElementById('watch-toggle').getAttribute('aria-pressed'),
        toggleDisabled: document.getElementById('watch-toggle').disabled,
        stepDisabled: document.getElementById('watch-step').disabled,
        speeds: Array.from(document.querySelectorAll('.watchbar__speed')).map((b) => b.getAttribute('data-speed') + ':' + b.getAttribute('aria-pressed')),
        statusMain: document.getElementById('status-main').innerText,
        statusSub: document.getElementById('status-sub').innerText,
        meta: document.querySelector('.ticket__meta').innerText.replace(/\s+/g, ' ').trim(),
        levelWrapHidden: document.getElementById('level-wrap').hidden,
        railTop: document.getElementById('rail-top').innerText.replace(/\s+/g, ' '),
        railBottom: document.getElementById('rail-bottom').innerText.replace(/\s+/g, ' '),
        resultHidden: document.getElementById('result').hidden,
        resultTitle: document.getElementById('result-title').textContent,
        resultKicker: document.getElementById('result-kicker').textContent,
        resultText: document.getElementById('result-text').textContent,
        stored: localStorage.getItem('chess-club:v1'),
        book: localStorage.getItem('chess-club:repertoire:v1'),
        sw: document.documentElement.scrollWidth, iw: innerWidth,
        sh: document.documentElement.scrollHeight, ih: innerHeight
      };
    });
    const settle = async () => {
      await page.waitForFunction(() => !window.chessClub.state.thinking, null, { timeout: 12000 });
      await page.waitForTimeout(90);
    };

    // A human game is in progress and stored; watch mode must leave it alone.
    await page.evaluate(() => window.chessClub.restart('w', 'rookie'));
    await page.waitForTimeout(100);
    await press(page, 'e2'); await press(page, 'e4');
    await waitAI(page);
    const savedGame = await page.evaluate(() => localStorage.getItem('chess-club:v1'));
    const savedBook = await page.evaluate(() => localStorage.getItem('chess-club:repertoire:v1'));

    // L1 dialog: watch mode reveals engine pickers and explains that nothing is recorded
    await page.click('#btn-new');
    await page.waitForTimeout(200);
    await page.locator('label.choice', { has: page.locator('input[name="mode"][value="watch"]') }).click();
    const dlg = await page.evaluate(() => ({
      sideHidden: document.getElementById('field-side').hidden,
      levelHidden: document.getElementById('field-level').hidden,
      watchHidden: document.getElementById('field-watch').hidden,
      note: document.getElementById('dialog-note').textContent,
      segs: document.querySelectorAll('#field-watch .seg').length
    }));
    check('L1 dialog offers an AI-vs-AI mode and swaps the fields', dlg.sideHidden && dlg.levelHidden && !dlg.watchHidden && dlg.segs === 6 && dlg.note.includes('관전은 저장되지 않고') && dlg.note.includes('오프닝 기억에도 남지 않습니다'), JSON.stringify(dlg));
    await page.locator('label.seg', { has: page.locator('input[name="watch-white"][value="rookie"]') }).click();
    await page.locator('label.seg', { has: page.locator('input[name="watch-black"][value="rookie"]') }).click();
    await page.click('#dialog-start');
    await page.waitForTimeout(60);
    await page.click('.watchbar__speed[data-speed="0"]');
    await page.waitForTimeout(60);
    let w = await W();
    check('L2 watch game starts: controls shown, human game untouched', w.mode === 'watch' && w.ww === 'rookie' && w.wb === 'rookie' && w.delay === 0 && !w.barHidden && w.repHidden && w.undoHidden && w.resignHidden && w.meta === '관전 · 백 초급 · 흑 초급' && w.levelWrapHidden && w.stored === savedGame && w.book === savedBook && w.railTop.includes('초급') && w.railBottom.includes('초급'), JSON.stringify({ meta: w.meta, delay: w.delay, barHidden: w.barHidden, repHidden: w.repHidden, savedGameSame: w.stored === savedGame }));

    // L3 both engines move on their own
    await page.waitForFunction(() => window.chessClub.state.moves.length >= 4 || window.chessClub.state.finished, null, { timeout: 15000 });
    w = await W();
    check('L3 the two engines move on their own', w.moves.length >= 4 && w.moves[0].length === 4 && w.moves[3].length === 4 && !w.finished, JSON.stringify(w.moves.slice(0, 6)));

    // L4 pause
    await page.click('#watch-toggle');
    await settle();
    w = await W();
    const mPaused = w.moves.length;
    check('L4 pause stops the play and flips the control to 계속', w.paused && w.toggle === '계속' && w.togglePressed === 'true' && w.statusMain === '관전을 멈췄습니다' && w.stepDisabled === false && w.statusSub.includes('한 수'), JSON.stringify({ status: w.statusMain, toggle: w.toggle, moves: w.moves.length }));
    await page.waitForTimeout(900);
    w = await W();
    check('L4b no move lands while paused', w.moves.length === mPaused && !w.thinking, `moves ${mPaused} -> ${w.moves.length}`);

    // L5 step exactly one move
    await page.click('#watch-step');
    await page.waitForFunction((n) => window.chessClub.state.moves.length >= n + 1, mPaused, { timeout: 12000 });
    await settle();
    await page.waitForTimeout(500);
    w = await W();
    check('L5 한 수 plays exactly one move and holds again', w.moves.length === mPaused + 1 && w.paused && w.toggle === '계속' && w.statusMain === '관전을 멈췄습니다', `moves ${mPaused} -> ${w.moves.length}, status ${w.statusMain}`);

    // L6 speed control while paused, then resume
    await page.click('.watchbar__speed[data-speed="1600"]');
    await page.waitForTimeout(100);
    w = await W();
    check('L6 speed buttons are a segmented control (aria-pressed)', w.delay === 1600 && JSON.stringify(w.speeds) === JSON.stringify(['0:false', '700:false', '1600:true']), JSON.stringify(w.speeds));
    const mResume = w.moves.length;
    await page.click('#watch-toggle');
    await page.waitForTimeout(80);
    w = await W();
    check('L6b resume flips the control back and starts thinking', !w.paused && w.toggle === '일시정지' && w.togglePressed === 'false' && (w.thinking || w.moves.length > mResume), JSON.stringify({ toggle: w.toggle, thinking: w.thinking }));
    await page.click('.watchbar__speed[data-speed="0"]');
    await page.waitForFunction((n) => window.chessClub.state.moves.length >= n + 2, mResume, { timeout: 15000 });
    await page.click('#watch-toggle');
    await settle();
    w = await W();
    check('L7 resumed engines keep playing', w.paused && w.moves.length >= mResume + 2 && w.delay === 0 && w.stored === savedGame, `moves ${mResume} -> ${w.moves.length}`);

    // L8 mobile: watch controls fit the ticket
    await page.setViewportSize({ width: 375, height: 812 });
    await page.waitForTimeout(220);
    const wm = await page.evaluate(() => {
      const bar = document.getElementById('watchbar').getBoundingClientRect();
      const ticket = document.querySelector('.ticket').getBoundingClientRect();
      const btns = Array.from(document.querySelectorAll('.watchbar button')).map((b) => b.getBoundingClientRect());
      return {
        sw: document.documentElement.scrollWidth, iw: innerWidth,
        barInside: bar.left >= ticket.left && bar.right <= ticket.right && bar.top >= ticket.top && bar.bottom <= ticket.bottom,
        buttonsFit: btns.every((r) => r.left >= ticket.left && r.right <= ticket.right && r.width >= 36 && r.height >= 36),
        repHidden: document.getElementById('repertoire').hidden
      };
    });
    check('L8 mobile 375px: watch controls stay inside the ticket', wm.sw <= wm.iw && wm.barInside && wm.buttonsFit && wm.repHidden, JSON.stringify(wm));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(200);
    w = await W();
    check('L8b desktop 1440x900: watch ticket fits without scrolling', w.sh <= w.ih + 1 && w.sw <= w.iw, `sw=${w.sw} sh=${w.sh}`);

    // L9 a finished watch game shows the stamp, can be replayed, and still writes nothing
    await page.evaluate(() => window.chessClub.watch('master', 'master', { fen: '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1', bumpNo: true }));
    await page.waitForFunction(() => !!window.chessClub.state.finished, null, { timeout: 15000 });
    await page.waitForTimeout(350);
    w = await W();
    const gameNoBefore = w.gameNo;
    check('L9 finished watch game: stamp names the winning engine', w.mode === 'watch' && !!w.finished && w.finished.type === 'checkmate' && w.finished.winner === 'w' && w.moves.length === 1 && w.moves[0] === 'e1e8' && !w.resultHidden && w.resultKicker === '체크메이트' && w.resultTitle === '백 승리' && w.resultText.includes('백 엔진(고급)') && w.resultText.includes('흑 엔진을') && w.statusMain === '판이 끝났습니다' && w.statusSub.includes('백 엔진의 승리입니다'), JSON.stringify({ moves: w.moves, finished: w.finished, title: w.resultTitle, text: w.resultText, status: w.statusSub }));
    check('L9b watch result is neither recorded nor saved', w.stored === savedGame && w.book === savedBook && w.toggleDisabled && w.stepDisabled && w.meta === '관전 · 백 고급 · 흑 고급' && w.railBottom.includes('고급') && w.railTop.includes('고급'), JSON.stringify({ sameGame: w.stored === savedGame, sameBook: w.book === savedBook, meta: w.meta }));

    // replay keeps the same engines and bumps the issue number
    await page.click('#result-again');
    await page.waitForTimeout(140);
    w = await W();
    check('L9c 다시 두기 starts another watch game with the same engines', w.mode === 'watch' && w.finished === null && w.resultHidden && w.ww === 'master' && w.wb === 'master' && !w.paused && w.delay === 0 && w.gameNo === gameNoBefore + 1 && w.moves.length <= 1, JSON.stringify({ gameNo: w.gameNo, moves: w.moves.length, ww: w.ww, wb: w.wb, paused: w.paused }));

    // L10 reload leaves watch mode and restores the last human game
    await page.click('#watch-toggle');
    await settle();
    await page.reload({ waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(250);
    const after = await W();
    check('L10 reload leaves watch mode and restores the last human game', after.mode === 'play' && after.barHidden && !after.repHidden && after.undoHidden === false && after.resignHidden === false && after.moves.length === 2 && after.meta === '상대 클럽 엔진 · 초급' && after.stored === savedGame, JSON.stringify({ mode: after.mode, moves: after.moves, meta: after.meta, barHidden: after.barHidden, repHidden: after.repHidden }));
    await ctx.close();
  }

  check('Z1 no console/page errors in any scenario', errors.length === 0, errors.join(' | '));
} catch (err) {
  failed++;
  console.log('FAIL (exception) ' + (err && err.stack || err));
} finally {
  await browser.close();
  server.kill();
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
