/*
 * 체스 클럽 — engine worker. Keeps the search off the main thread.
 * Classic worker (importScripts) so it also runs from any static server.
 */
/* global importScripts, ChessAI */
importScripts('core.js', 'eval-weights.js', 'ai.js');

self.onmessage = function (e) {
  var d = e.data || {};
  if (d.type !== 'think') return;
  try {
    var result = ChessAI.think(d.fen, d.opts || {});
    self.postMessage({ type: 'result', id: d.id, result: result });
  } catch (err) {
    self.postMessage({ type: 'error', id: d.id, message: String((err && err.message) || err) });
  }
};
