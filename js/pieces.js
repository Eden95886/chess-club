/*
 * 체스 클럽 — piece set & UI icons (inline SVG sprite, injected once at boot)
 * One geometry per piece type; colours come from CSS custom properties:
 *   --pc-fill  body,  --pc-line outline,  --pc-detail inner cut lines
 */
(function (root) {
  'use strict';

  var STROKE = 'fill="var(--pc-fill)" stroke="var(--pc-line)" stroke-width="3.4" stroke-linejoin="round" stroke-linecap="round"';

  var SHAPES = {
    pawn: [
      '<circle cx="50" cy="33" r="13"/>',
      '<rect x="38" y="45.5" width="24" height="8" rx="4"/>',
      '<path d="M41.5 53.5C43.5 62 40.5 71 34 80H66C59.5 71 56.5 62 58.5 53.5Z"/>',
      '<rect x="27" y="80" width="46" height="11" rx="4"/>'
    ].join(''),

    rook: [
      '<rect x="25" y="15" width="12" height="18" rx="2"/>',
      '<rect x="44" y="15" width="12" height="18" rx="2"/>',
      '<rect x="63" y="15" width="12" height="18" rx="2"/>',
      '<rect x="25" y="29" width="50" height="13" rx="3"/>',
      '<rect x="34" y="42" width="32" height="7" rx="3"/>',
      '<path d="M36.5 49H63.5L68 80H32Z"/>',
      '<rect x="24" y="80" width="52" height="11" rx="4"/>'
    ].join(''),

    bishop: [
      '<circle cx="50" cy="13.5" r="5.5"/>',
      '<path d="M50 21.5C61 28.5 66 42 61 54C58 60.5 54 63.5 50 63.5C46 63.5 42 60.5 39 54C34 42 39 28.5 50 21.5Z"/>',
      '<rect x="36" y="62.5" width="28" height="8" rx="4"/>',
      '<path d="M40 70.5H60L65 81H35Z"/>',
      '<rect x="25" y="81" width="50" height="10" rx="4"/>'
    ].join(''),

    knight: [
      '<path d="M33 80C31 68 33 57.5 39.5 50.5L24 58C18 60.5 13.5 55.5 16.5 48.5C19.5 42 29 35 37.5 25L39 8.5L49 20.5L57 6.5C61 22 69 38 74 52C78 62 76 72 72 80Z"/>',
      '<rect x="25" y="80" width="50" height="11" rx="4"/>'
    ].join(''),

    queen: [
      '<circle cx="21" cy="29" r="5"/>',
      '<circle cx="39" cy="20.5" r="5"/>',
      '<circle cx="50" cy="16" r="5.5"/>',
      '<circle cx="61" cy="20.5" r="5"/>',
      '<circle cx="79" cy="29" r="5"/>',
      '<path d="M22 32L31 55H69L78 32L67 42L61 23L55 41L50 19L45 41L39 23L33 42Z"/>',
      '<rect x="29" y="54" width="42" height="9" rx="4"/>',
      '<path d="M36.5 63H63.5L68 81H32Z"/>',
      '<rect x="24" y="81" width="52" height="10" rx="4"/>'
    ].join(''),

    king: [
      '<path d="M45.5 5.5H54.5V12.5H62V21.5H54.5V31H45.5V21.5H38V12.5H45.5Z"/>',
      '<path d="M30 45C30 34 40 29.5 50 29.5C60 29.5 70 34 70 45L66 55H34Z"/>',
      '<rect x="31" y="54" width="38" height="9" rx="4"/>',
      '<path d="M37 63H63L68 81H32Z"/>',
      '<rect x="24" y="81" width="52" height="10" rx="4"/>'
    ].join('')
  };

  var DETAILS = {
    pawn: '<path d="M37 85.5H63"/>',
    rook: '<path d="M39 58H61"/><path d="M35 85.5H65"/>',
    bishop: '<path d="M56.5 34L47 46.5"/><path d="M35 85.5H65"/>',
    knight: '<path d="M60 30C66 42 69 54 67 67"/><path d="M51 21C52 25 53 28 55 31"/><path d="M35 85.5H65"/>',
    queen: '<path d="M35 85.5H65"/>',
    king: '<path d="M35 85.5H65"/>'
  };

  var FACES = {
    pawn: '<circle cx="35" cy="39.5" r="2.4" fill="var(--pc-detail)"/>',
    knight: ''
  };

  var TYPES = ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king'];
  var CODE_TO_TYPE = ['', 'pawn', 'knight', 'bishop', 'rook', 'queen', 'king'];
  var TYPE_KO = { pawn: '폰', knight: '나이트', bishop: '비숍', rook: '룩', queen: '퀸', king: '킹' };

  function symbolFor(type) {
    var detail = DETAILS[type] || '';
    var face = FACES[type] || '';
    return '<symbol id="shape-' + type + '" viewBox="0 0 100 100">' +
      '<g ' + STROKE + '>' + SHAPES[type] + '</g>' +
      (face || '') +
      '<g fill="none" stroke="var(--pc-detail)" stroke-width="2.4" stroke-linecap="round">' + detail + '</g>' +
      '</symbol>';
  }

  var ICONS = {
    soundOn: '<path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5H4Z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6"/><path d="M18 6.5a7.6 7.6 0 0 1 0 11"/>',
    soundOff: '<path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5H4Z"/><path d="M16 9.5l5 5"/><path d="M21 9.5l-5 5"/>',
    undo: '<path d="M8.5 5.5 4 10l4.5 4.5"/><path d="M4 10h10a5 5 0 0 1 0 10h-2.5"/>',
    plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
    flag: '<path d="M6 21V4"/><path d="M6 4.5h11.5l-2.5 4 2.5 4H6"/>',
    arrowRight: '<path d="M4 12h15"/><path d="M13 6l6 6-6 6"/>',
    close: '<path d="M6 6l12 12"/><path d="M18 6 6 18"/>'
  };

  var ICON_SYMBOLS = Object.keys(ICONS).map(function (name) {
    return '<symbol id="icon-' + name + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' + ICONS[name] + '</symbol>';
  }).join('');

  var SPRITE = '<svg xmlns="http://www.w3.org/2000/svg" class="sprite" aria-hidden="true" focusable="false"><defs>' +
    TYPES.map(symbolFor).join('') + ICON_SYMBOLS + '</defs></svg>';

  function pieceSVG(code, extraClass) {
    var type = CODE_TO_TYPE[code & 7];
    var color = (code >> 3) === 0 ? 'w' : 'b';
    return '<svg class="piece piece--' + color + (extraClass ? ' ' + extraClass : '') + '" viewBox="0 0 100 100" aria-hidden="true" focusable="false">' +
      '<use href="#shape-' + type + '"/></svg>';
  }

  function iconSVG(name, extraClass) {
    return '<svg class="icon' + (extraClass ? ' ' + extraClass : '') + '" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><use href="#icon-' + name + '"/></svg>';
  }

  function inject() {
    if (document.querySelector('.sprite')) return;
    var holder = document.createElement('div');
    holder.innerHTML = SPRITE;
    var node = holder.firstChild;
    document.body.insertBefore(node, document.body.firstChild);
  }

  root.ChessPieces = {
    sprite: SPRITE, inject: inject, pieceSVG: pieceSVG, iconSVG: iconSVG,
    typeOf: function (code) { return CODE_TO_TYPE[code & 7]; },
    nameKo: function (type) { return TYPE_KO[type]; }
  };
})(window);
