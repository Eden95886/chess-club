/*
 * 체스 클럽 — rules core
 * 0x88 board representation. Works as a classic browser script (window.ChessCore)
 * and as a CommonJS module for the Node test suite.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ChessCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var WHITE = 0, BLACK = 1;
  var PAWN = 1, KNIGHT = 2, BISHOP = 3, ROOK = 4, QUEEN = 5, KING = 6;

  var FLAG_NONE = 0, FLAG_DOUBLE = 1, FLAG_EP = 2, FLAG_CASTLE_K = 3, FLAG_CASTLE_Q = 4;

  var START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  var PIECE_CHARS = ' pnbrqk';
  var FILES = 'abcdefgh';
  var MAX_PLY = 1024;

  var KNIGHT_OFFSETS = [-33, -31, -18, -14, 14, 18, 31, 33];
  var BISHOP_OFFSETS = [-17, -15, 15, 17];
  var ROOK_OFFSETS = [-16, -1, 1, 16];
  var QUEEN_OFFSETS = [-17, -16, -15, -1, 1, 15, 16, 17];
  var KING_OFFSETS = [-17, -16, -15, -1, 1, 15, 16, 17];

  /* ---------- Zobrist hashing (deterministic xorshift32) ---------- */
  var zPiece = [new Int32Array(7 * 128), new Int32Array(7 * 128)];
  var zSide = 0;
  var zCastle = new Int32Array(16);
  var zEp = new Int32Array(8);

  (function initZobrist() {
    var seed = 0x2545f491;
    function rnd() {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
      return seed | 0;
    }
    for (var c = 0; c < 2; c++) {
      for (var t = 1; t <= 6; t++) {
        for (var sq = 0; sq < 128; sq++) {
          zPiece[c][t * 128 + sq] = rnd();
        }
      }
    }
    zSide = rnd();
    for (var i = 0; i < 16; i++) zCastle[i] = rnd();
    for (var f = 0; f < 8; f++) zEp[f] = rnd();
  })();

  /* ---------- Castling right masks, indexed by 0x88 square ---------- */
  var CASTLE_MASK = new Int8Array(128);
  (function initCastleMask() {
    for (var i = 0; i < 128; i++) CASTLE_MASK[i] = 15;
    CASTLE_MASK[4] = 15 & ~3;    // e1 moved: lose WK + WQ
    CASTLE_MASK[0] = 15 & ~2;    // a1: WQ
    CASTLE_MASK[7] = 15 & ~1;    // h1: WK
    CASTLE_MASK[116] = 15 & ~12; // e8: BK + BQ
    CASTLE_MASK[112] = 15 & ~8;  // a8: BQ
    CASTLE_MASK[119] = 15 & ~4;  // h8: BK
  })();

  /* ---------- Square helpers ---------- */
  function squareName(sq) {
    return FILES[sq & 7] + ((sq >> 4) + 1);
  }
  function parseSquare(name) {
    var f = name.charCodeAt(0) - 97;
    var r = name.charCodeAt(1) - 49;
    if (f < 0 || f > 7 || r < 0 || r > 7) return -1;
    return (r << 4) | f;
  }
  function to64(sq) { return ((sq >> 4) << 3) | (sq & 7); }
  function from64(i) { return ((i >> 3) << 4) | (i & 7); }

  /* ---------- Move encoding ---------- */
  // bits 0-6: from, 7-13: to, 14-16: promo type (0 or 2..5), 17+: flag
  function encodeMove(from, to, promo, flags) {
    return from | (to << 7) | ((promo || 0) << 14) | ((flags || 0) << 17);
  }
  function moveFrom(m) { return m & 0x7f; }
  function moveTo(m) { return (m >> 7) & 0x7f; }
  function movePromo(m) { return (m >> 14) & 7; }
  function moveFlags(m) { return m >> 17; }

  var PROMO_CHARS = { 2: 'n', 3: 'b', 4: 'r', 5: 'q' };

  function moveToUCI(m) {
    return squareName(m & 0x7f) + squareName((m >> 7) & 0x7f) + (PROMO_CHARS[(m >> 14) & 7] || '');
  }

  /* ---------- State ---------- */
  function makeEmptyState() {
    return {
      board: new Int8Array(128),
      turn: WHITE,
      castling: 0,
      ep: -1,
      halfmove: 0,
      fullmove: 1,
      kings: [-1, -1],
      hash: 0,
      ply: 0,
      // undo stacks
      uMove: new Int32Array(MAX_PLY),
      uCaptured: new Int8Array(MAX_PLY),
      uCapSq: new Int16Array(MAX_PLY),
      uCastle: new Int8Array(MAX_PLY),
      uEp: new Int16Array(MAX_PLY),
      uHalf: new Int16Array(MAX_PLY),
      uHash: new Int32Array(MAX_PLY),
      moveStack: new Int32Array(MAX_PLY),
      hashHistory: new Int32Array(MAX_PLY)
    };
  }

  function computeHash(st) {
    var h = 0, b = st.board;
    for (var sq = 0; sq < 128; sq++) {
      if (sq & 0x88) { sq += 7; continue; }
      var p = b[sq];
      if (p) h ^= zPiece[p >> 3][(p & 7) * 128 + sq];
    }
    if (st.turn === BLACK) h ^= zSide;
    h ^= zCastle[st.castling];
    if (st.ep !== -1) h ^= zEp[st.ep & 7];
    return h | 0;
  }

  function fromFEN(fen) {
    var st = makeEmptyState();
    var parts = String(fen).trim().split(/\s+/);
    var rows = parts[0].split('/');
    if (rows.length !== 8) throw new Error('Bad FEN: ' + fen);
    for (var r = 0; r < 8; r++) {
      var file = 0, row = rows[r];
      for (var i = 0; i < row.length; i++) {
        var ch = row[i];
        if (ch >= '1' && ch <= '8') { file += +ch; continue; }
        var lower = ch.toLowerCase();
        var type = PIECE_CHARS.indexOf(lower);
        if (type < 1 || file > 7) throw new Error('Bad FEN: ' + fen);
        var color = ch === lower ? BLACK : WHITE;
        var sq = ((7 - r) << 4) | file;
        st.board[sq] = type | (color << 3);
        if (type === KING) st.kings[color] = sq;
        file++;
      }
    }
    st.turn = parts[1] === 'b' ? BLACK : WHITE;
    st.castling = 0;
    var cr = parts[2] || '-';
    if (cr.indexOf('K') >= 0) st.castling |= 1;
    if (cr.indexOf('Q') >= 0) st.castling |= 2;
    if (cr.indexOf('k') >= 0) st.castling |= 4;
    if (cr.indexOf('q') >= 0) st.castling |= 8;
    st.ep = (parts[3] && parts[3] !== '-') ? parseSquare(parts[3]) : -1;
    st.halfmove = parts[4] ? parseInt(parts[4], 10) || 0 : 0;
    st.fullmove = parts[5] ? parseInt(parts[5], 10) || 1 : 1;
    st.hash = computeHash(st);
    st.hashHistory[0] = st.hash;
    return st;
  }

  function toFEN(st) {
    var rows = [];
    for (var r = 7; r >= 0; r--) {
      var row = '', empty = 0;
      for (var f = 0; f < 8; f++) {
        var p = st.board[(r << 4) | f];
        if (!p) { empty++; continue; }
        if (empty) { row += empty; empty = 0; }
        var ch = PIECE_CHARS[p & 7];
        row += (p >> 3) === WHITE ? ch.toUpperCase() : ch;
      }
      if (empty) row += empty;
      rows.push(row);
    }
    var cr = '';
    if (st.castling & 1) cr += 'K';
    if (st.castling & 2) cr += 'Q';
    if (st.castling & 4) cr += 'k';
    if (st.castling & 8) cr += 'q';
    return rows.join('/') + ' ' + (st.turn === WHITE ? 'w' : 'b') + ' ' + (cr || '-') + ' ' +
      (st.ep === -1 ? '-' : squareName(st.ep)) + ' ' + st.halfmove + ' ' + st.fullmove;
  }

  function cloneState(st) {
    var copy = fromFEN(toFEN(st));
    return copy;
  }

  function initialState() { return fromFEN(START_FEN); }

  /* ---------- Attack detection ---------- */
  function isSquareAttacked(st, sq, by) {
    var b = st.board, i, t, p;

    // pawns
    if (by === WHITE) {
      t = sq - 15; if (!(t & 0x88) && b[t] === PAWN) return true;
      t = sq - 17; if (!(t & 0x88) && b[t] === PAWN) return true;
    } else {
      t = sq + 15; if (!(t & 0x88) && b[t] === (PAWN | 8)) return true;
      t = sq + 17; if (!(t & 0x88) && b[t] === (PAWN | 8)) return true;
    }

    // knights
    var kn = KNIGHT | (by << 3);
    for (i = 0; i < 8; i++) {
      t = sq + KNIGHT_OFFSETS[i];
      if (!(t & 0x88) && b[t] === kn) return true;
    }

    // king
    var kg = KING | (by << 3);
    for (i = 0; i < 8; i++) {
      t = sq + KING_OFFSETS[i];
      if (!(t & 0x88) && b[t] === kg) return true;
    }

    // bishops / queens (diagonals)
    var bi = BISHOP | (by << 3), qu = QUEEN | (by << 3);
    for (i = 0; i < 4; i++) {
      t = sq + BISHOP_OFFSETS[i];
      while (!(t & 0x88)) {
        p = b[t];
        if (p) { if (p === bi || p === qu) return true; break; }
        t += BISHOP_OFFSETS[i];
      }
    }

    // rooks / queens (orthogonals)
    var rk = ROOK | (by << 3);
    for (i = 0; i < 4; i++) {
      t = sq + ROOK_OFFSETS[i];
      while (!(t & 0x88)) {
        p = b[t];
        if (p) { if (p === rk || p === qu) return true; break; }
        t += ROOK_OFFSETS[i];
      }
    }
    return false;
  }

  function inCheck(st, color) {
    if (color === undefined) color = st.turn;
    return isSquareAttacked(st, st.kings[color], color ^ 1);
  }

  /* ---------- Pseudo-legal move generation ---------- */
  function addPromotions(out, from, to) {
    out.push(encodeMove(from, to, QUEEN, 0));
    out.push(encodeMove(from, to, ROOK, 0));
    out.push(encodeMove(from, to, BISHOP, 0));
    out.push(encodeMove(from, to, KNIGHT, 0));
  }

  function genSliding(st, sq, us, offsets, out) {
    var b = st.board;
    for (var i = 0; i < offsets.length; i++) {
      var t = sq + offsets[i];
      while (!(t & 0x88)) {
        var p = b[t];
        if (p === 0) out.push(encodeMove(sq, t, 0, 0));
        else { if ((p >> 3) !== us) out.push(encodeMove(sq, t, 0, 0)); break; }
        t += offsets[i];
      }
    }
  }

  function generateMoves(st, out) {
    out = out || [];
    out.length = 0;
    var b = st.board, us = st.turn, them = us ^ 1;
    for (var sq = 0; sq < 128; sq++) {
      if (sq & 0x88) { sq += 7; continue; }
      var p = b[sq];
      if (!p || (p >> 3) !== us) continue;
      var type = p & 7, i, t, cap, f;

      if (type === PAWN) {
        f = sq & 7;
        if (us === WHITE) {
          var one = sq + 16;
          if (b[one] === 0) {
            if (one >= 112) addPromotions(out, sq, one);
            else {
              out.push(encodeMove(sq, one, 0, 0));
              if ((sq >> 4) === 1 && b[one + 16] === 0) out.push(encodeMove(sq, one + 16, 0, FLAG_DOUBLE));
            }
          }
          if (f > 0) {
            t = sq + 15; cap = b[t];
            if (cap && (cap >> 3) === them) { if (t >= 112) addPromotions(out, sq, t); else out.push(encodeMove(sq, t, 0, 0)); }
            else if (t === st.ep) out.push(encodeMove(sq, t, 0, FLAG_EP));
          }
          if (f < 7) {
            t = sq + 17; cap = b[t];
            if (cap && (cap >> 3) === them) { if (t >= 112) addPromotions(out, sq, t); else out.push(encodeMove(sq, t, 0, 0)); }
            else if (t === st.ep) out.push(encodeMove(sq, t, 0, FLAG_EP));
          }
        } else {
          var oneB = sq - 16;
          if (b[oneB] === 0) {
            if (oneB < 16) addPromotions(out, sq, oneB);
            else {
              out.push(encodeMove(sq, oneB, 0, 0));
              if ((sq >> 4) === 6 && b[oneB - 16] === 0) out.push(encodeMove(sq, oneB - 16, 0, FLAG_DOUBLE));
            }
          }
          if (f > 0) {
            t = sq - 17; cap = b[t];
            if (cap && (cap >> 3) === them) { if (t < 16) addPromotions(out, sq, t); else out.push(encodeMove(sq, t, 0, 0)); }
            else if (t === st.ep) out.push(encodeMove(sq, t, 0, FLAG_EP));
          }
          if (f < 7) {
            t = sq - 15; cap = b[t];
            if (cap && (cap >> 3) === them) { if (t < 16) addPromotions(out, sq, t); else out.push(encodeMove(sq, t, 0, 0)); }
            else if (t === st.ep) out.push(encodeMove(sq, t, 0, FLAG_EP));
          }
        }
      } else if (type === KNIGHT) {
        for (i = 0; i < 8; i++) {
          t = sq + KNIGHT_OFFSETS[i];
          if (t & 0x88) continue;
          cap = b[t];
          if (cap === 0 || (cap >> 3) === them) out.push(encodeMove(sq, t, 0, 0));
        }
      } else if (type === BISHOP) {
        genSliding(st, sq, us, BISHOP_OFFSETS, out);
      } else if (type === ROOK) {
        genSliding(st, sq, us, ROOK_OFFSETS, out);
      } else if (type === QUEEN) {
        genSliding(st, sq, us, QUEEN_OFFSETS, out);
      } else { // KING
        for (i = 0; i < 8; i++) {
          t = sq + KING_OFFSETS[i];
          if (t & 0x88) continue;
          cap = b[t];
          if (cap === 0 || (cap >> 3) === them) out.push(encodeMove(sq, t, 0, 0));
        }
        // castling
        if (us === WHITE && sq === 4) {
          if ((st.castling & 1) && b[5] === 0 && b[6] === 0 && !isSquareAttacked(st, 4, BLACK) && !isSquareAttacked(st, 5, BLACK)) {
            out.push(encodeMove(4, 6, 0, FLAG_CASTLE_K));
          }
          if ((st.castling & 2) && b[3] === 0 && b[2] === 0 && b[1] === 0 && !isSquareAttacked(st, 4, BLACK) && !isSquareAttacked(st, 3, BLACK)) {
            out.push(encodeMove(4, 2, 0, FLAG_CASTLE_Q));
          }
        } else if (us === BLACK && sq === 116) {
          if ((st.castling & 4) && b[117] === 0 && b[118] === 0 && !isSquareAttacked(st, 116, WHITE) && !isSquareAttacked(st, 117, WHITE)) {
            out.push(encodeMove(116, 118, 0, FLAG_CASTLE_K));
          }
          if ((st.castling & 8) && b[115] === 0 && b[114] === 0 && b[113] === 0 && !isSquareAttacked(st, 116, WHITE) && !isSquareAttacked(st, 115, WHITE)) {
            out.push(encodeMove(116, 114, 0, FLAG_CASTLE_Q));
          }
        }
      }
    }
    return out;
  }

  /* ---------- Make / unmake ---------- */
  function makeMove(st, move) {
    var from = move & 0x7f, to = (move >> 7) & 0x7f, promo = (move >> 14) & 7, flags = move >> 17;
    var us = st.turn, them = us ^ 1, b = st.board;
    var piece = b[from], type = piece & 7;
    var capSq = to, captured;

    if (flags === FLAG_EP) {
      capSq = us === WHITE ? to - 16 : to + 16;
      captured = b[capSq];
    } else {
      captured = b[to];
    }

    var ply = st.ply;
    st.uMove[ply] = move;
    st.uCaptured[ply] = captured;
    st.uCapSq[ply] = capSq;
    st.uCastle[ply] = st.castling;
    st.uEp[ply] = st.ep;
    st.uHalf[ply] = st.halfmove;
    st.uHash[ply] = st.hash;

    var hash = st.hash;
    hash ^= zPiece[us][type * 128 + from];
    if (captured) hash ^= zPiece[them][(captured & 7) * 128 + capSq];
    if (promo) hash ^= zPiece[us][promo * 128 + to];
    else hash ^= zPiece[us][type * 128 + to];

    b[from] = 0;
    if (flags === FLAG_EP) b[capSq] = 0;
    b[to] = promo ? (promo | (us << 3)) : piece;

    if (flags === FLAG_CASTLE_K) {
      var rkf = us === WHITE ? 7 : 119, rkt = rkf - 2;
      b[rkt] = b[rkf]; b[rkf] = 0;
      hash ^= zPiece[us][ROOK * 128 + rkf] ^ zPiece[us][ROOK * 128 + rkt];
    } else if (flags === FLAG_CASTLE_Q) {
      var rqf = us === WHITE ? 0 : 112, rqt = rqf + 3;
      b[rqt] = b[rqf]; b[rqf] = 0;
      hash ^= zPiece[us][ROOK * 128 + rqf] ^ zPiece[us][ROOK * 128 + rqt];
    }

    if (type === KING) st.kings[us] = to;

    var newCastle = st.castling & CASTLE_MASK[from] & CASTLE_MASK[to];
    if (newCastle !== st.castling) {
      hash ^= zCastle[st.castling] ^ zCastle[newCastle];
      st.castling = newCastle;
    }

    if (st.ep !== -1) hash ^= zEp[st.ep & 7];
    if (flags === FLAG_DOUBLE) {
      st.ep = us === WHITE ? from + 16 : from - 16;
      hash ^= zEp[st.ep & 7];
    } else {
      st.ep = -1;
    }

    st.halfmove = (type === PAWN || captured) ? 0 : st.halfmove + 1;
    if (us === BLACK) st.fullmove++;
    st.turn = them;
    hash ^= zSide;
    st.hash = hash | 0;
    st.ply = ply + 1;
    st.moveStack[ply] = move;
    st.hashHistory[ply + 1] = st.hash;
  }

  function unmakeMove(st) {
    var ply = st.ply - 1;
    if (ply < 0) return;
    var move = st.uMove[ply];
    var from = move & 0x7f, to = (move >> 7) & 0x7f, promo = (move >> 14) & 7, flags = move >> 17;
    var us = st.turn ^ 1;
    var b = st.board;
    var moved = b[to], type = moved & 7;

    b[from] = promo ? (PAWN | (us << 3)) : moved;
    b[to] = 0;

    if (flags === FLAG_CASTLE_K) {
      var rkf = us === WHITE ? 7 : 119;
      b[rkf] = b[rkf - 2]; b[rkf - 2] = 0;
    } else if (flags === FLAG_CASTLE_Q) {
      var rqf = us === WHITE ? 0 : 112;
      b[rqf] = b[rqf + 3]; b[rqf + 3] = 0;
    }

    var cap = st.uCaptured[ply];
    if (cap) b[st.uCapSq[ply]] = cap;
    if (type === KING) st.kings[us] = from;

    st.castling = st.uCastle[ply];
    st.ep = st.uEp[ply];
    st.halfmove = st.uHalf[ply];
    st.hash = st.uHash[ply];
    if (us === BLACK) st.fullmove--;
    st.turn = us;
    st.ply = ply;
  }

  // Make a move only if it is legal. Returns true when applied.
  function makeMoveIfLegal(st, move) {
    var us = st.turn;
    makeMove(st, move);
    if (isSquareAttacked(st, st.kings[us], st.turn)) {
      unmakeMove(st);
      return false;
    }
    return true;
  }

  // Null move: pass the turn without touching the board (used by the search).
  function makeNullMove(st) {
    var ply = st.ply;
    st.uMove[ply] = 0;
    st.uCaptured[ply] = 0;
    st.uCastle[ply] = st.castling;
    st.uEp[ply] = st.ep;
    st.uHalf[ply] = st.halfmove;
    st.uHash[ply] = st.hash;
    var hash = st.hash;
    if (st.ep !== -1) hash ^= zEp[st.ep & 7];
    st.ep = -1;
    st.turn ^= 1;
    hash ^= zSide;
    st.hash = hash | 0;
    st.halfmove++;
    st.ply = ply + 1;
    st.moveStack[ply] = 0;
    st.hashHistory[ply + 1] = st.hash;
  }

  function unmakeNullMove(st) {
    var ply = st.ply - 1;
    st.castling = st.uCastle[ply];
    st.ep = st.uEp[ply];
    st.halfmove = st.uHalf[ply];
    st.hash = st.uHash[ply];
    st.turn ^= 1;
    st.ply = ply;
  }

  function legalMoves(st) {
    var pseudo = generateMoves(st, []);
    var out = [];
    for (var i = 0; i < pseudo.length; i++) {
      var m = pseudo[i];
      makeMove(st, m);
      if (!isSquareAttacked(st, st.kings[st.turn ^ 1], st.turn)) out.push(m);
      unmakeMove(st);
    }
    return out;
  }

  function isRepetition(st) {
    var h = st.hash, end = st.ply - st.halfmove;
    for (var i = st.ply - 2; i >= end; i -= 2) {
      if (st.hashHistory[i] === h) return true;
    }
    return false;
  }

  function uciToMove(st, uci) {
    var legal = legalMoves(st);
    for (var i = 0; i < legal.length; i++) {
      if (moveToUCI(legal[i]) === uci) return legal[i];
    }
    return 0;
  }

  function moveToSAN(st, move) {
    var legal = legalMoves(st);
    var from = move & 0x7f, to = (move >> 7) & 0x7f, promo = (move >> 14) & 7, flags = move >> 17;
    var san;
    if (flags === FLAG_CASTLE_K) san = 'O-O';
    else if (flags === FLAG_CASTLE_Q) san = 'O-O-O';
    else {
      var piece = st.board[from], type = piece & 7;
      var isCap = st.board[to] !== 0 || flags === FLAG_EP;
      san = '';
      if (type === PAWN) {
        if (isCap) san += FILES[from & 7] + 'x';
        san += squareName(to);
        if (promo) san += '=' + PIECE_CHARS[promo].toUpperCase();
      } else {
        san += PIECE_CHARS[type].toUpperCase();
        var sameFile = false, sameRank = false, ambiguous = false;
        for (var i = 0; i < legal.length; i++) {
          var m = legal[i], f2 = m & 0x7f, t2 = (m >> 7) & 0x7f;
          if (t2 !== to || f2 === from) continue;
          var p2 = st.board[f2];
          if ((p2 & 7) === type && (p2 >> 3) === (piece >> 3)) {
            ambiguous = true;
            if ((f2 & 7) === (from & 7)) sameFile = true;
            if ((f2 >> 4) === (from >> 4)) sameRank = true;
          }
        }
        if (ambiguous) {
          if (!sameFile) san += FILES[from & 7];
          else if (!sameRank) san += String((from >> 4) + 1);
          else san += squareName(from);
        }
        if (isCap) san += 'x';
        san += squareName(to);
      }
    }
    makeMove(st, move);
    if (isSquareAttacked(st, st.kings[st.turn], st.turn ^ 1)) {
      san += legalMoves(st).length === 0 ? '#' : '+';
    }
    unmakeMove(st);
    return san;
  }

  /* ---------- Draw helpers ---------- */
  function insufficientMaterial(st) {
    var b = st.board, wMinors = 0, bMinors = 0, wBishopColor = -1, bBishopColor = -1;
    for (var sq = 0; sq < 128; sq++) {
      if (sq & 0x88) { sq += 7; continue; }
      var p = b[sq];
      if (!p) continue;
      var type = p & 7, color = p >> 3;
      if (type === KING) continue;
      if (type === PAWN || type === ROOK || type === QUEEN) return false;
      var sqColor = ((sq >> 4) + (sq & 7)) & 1;
      if (type === KNIGHT) { if (color === WHITE) wMinors++; else bMinors++; }
      else if (type === BISHOP) {
        if (color === WHITE) { wMinors++; wBishopColor = sqColor; } else { bMinors++; bBishopColor = sqColor; }
      }
    }
    if (wMinors === 0 && bMinors === 0) return true;
    if (wMinors + bMinors === 1) return true;
    if (wMinors === 1 && bMinors === 1 && wBishopColor >= 0 && wBishopColor === bBishopColor) return true;
    return false;
  }

  /* ---------- Perft (used by the test suite) ---------- */
  function perft(st, depth) {
    if (depth === 0) return 1;
    var moves = generateMoves(st, []);
    var nodes = 0, us = st.turn;
    for (var i = 0; i < moves.length; i++) {
      makeMove(st, moves[i]);
      if (!isSquareAttacked(st, st.kings[us], st.turn)) nodes += perft(st, depth - 1);
      unmakeMove(st);
    }
    return nodes;
  }

  function perftDivide(st, depth) {
    var moves = generateMoves(st, []);
    var result = {}, us = st.turn, total = 0;
    for (var i = 0; i < moves.length; i++) {
      makeMove(st, moves[i]);
      if (!isSquareAttacked(st, st.kings[us], st.turn)) {
        var n = perft(st, depth - 1);
        result[moveToUCI(moves[i])] = n;
        total += n;
      }
      unmakeMove(st);
    }
    result.__total = total;
    return result;
  }

  return {
    WHITE: WHITE, BLACK: BLACK,
    PAWN: PAWN, KNIGHT: KNIGHT, BISHOP: BISHOP, ROOK: ROOK, QUEEN: QUEEN, KING: KING,
    FLAG_NONE: FLAG_NONE, FLAG_DOUBLE: FLAG_DOUBLE, FLAG_EP: FLAG_EP,
    FLAG_CASTLE_K: FLAG_CASTLE_K, FLAG_CASTLE_Q: FLAG_CASTLE_Q,
    START_FEN: START_FEN,
    KNIGHT_OFFSETS: KNIGHT_OFFSETS, BISHOP_OFFSETS: BISHOP_OFFSETS, ROOK_OFFSETS: ROOK_OFFSETS,
    QUEEN_OFFSETS: QUEEN_OFFSETS, KING_OFFSETS: KING_OFFSETS,
    squareName: squareName, parseSquare: parseSquare, to64: to64, from64: from64,
    encodeMove: encodeMove, moveFrom: moveFrom, moveTo: moveTo, movePromo: movePromo, moveFlags: moveFlags,
    moveToUCI: moveToUCI, uciToMove: uciToMove, moveToSAN: moveToSAN,
    fromFEN: fromFEN, toFEN: toFEN, initialState: initialState, cloneState: cloneState,
    isSquareAttacked: isSquareAttacked, inCheck: inCheck,
    generateMoves: generateMoves, legalMoves: legalMoves,
    makeMove: makeMove, unmakeMove: unmakeMove, makeMoveIfLegal: makeMoveIfLegal,
    makeNullMove: makeNullMove, unmakeNullMove: unmakeNullMove,
    isRepetition: isRepetition, insufficientMaterial: insufficientMaterial,
    perft: perft, perftDivide: perftDivide
  };
});
