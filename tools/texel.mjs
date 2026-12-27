/*
 * Texel-style logistic regression for the 체스 클럽 evaluation.
 *
 * Samples are (feature vector x, game score y) pairs from self-play, y in {0, 0.5, 1}
 * from white's point of view. The model is  p(white scores) = sigmoid(K * w·x)
 * with K = ln(10) / 400, so a 100 cp edge means ~64% expected score.
 * We minimise mean log-loss + ridge regularisation toward the default weights
 * with damped Newton iterations (IRLS). Pure functions, no engine dependency.
 */
export const SIGMOID_K = Math.LN10 / 400;

export function sigmoid(z) {
  if (z >= 0) return 1 / (1 + Math.exp(-z));
  const e = Math.exp(z);
  return e / (1 + e);
}

export function logLoss(weights, X, y, count, k = SIGMOID_K) {
  if (!count) return 0;
  const P = weights.length;
  let loss = 0;
  for (let i = 0; i < count; i++) {
    const off = i * P;
    let dot = 0;
    for (let j = 0; j < P; j++) dot += weights[j] * X[off + j];
    const z = k * dot;
    const softplus = z > 0 ? z + Math.log1p(Math.exp(-z)) : Math.log1p(Math.exp(z));
    loss += softplus - y[i] * z;
  }
  return loss / count;
}

/* Mean squared error between predicted expected score and the game score. */
export function scoreMse(weights, X, y, count, k = SIGMOID_K) {
  if (!count) return 0;
  const P = weights.length;
  let mse = 0;
  for (let i = 0; i < count; i++) {
    const off = i * P;
    let dot = 0;
    for (let j = 0; j < P; j++) dot += weights[j] * X[off + j];
    const d = sigmoid(k * dot) - y[i];
    mse += d * d;
  }
  return mse / count;
}

/* Solve A x = b (n x n, row-major) with partial pivoting. Returns null if singular. */
export function solveLinear(A, b, n) {
  const M = Float64Array.from(A);
  const v = Float64Array.from(b);
  for (let col = 0; col < n; col++) {
    let piv = col, best = Math.abs(M[col * n + col]);
    for (let r = col + 1; r < n; r++) {
      const a = Math.abs(M[r * n + col]);
      if (a > best) { best = a; piv = r; }
    }
    if (best < 1e-14) return null;
    if (piv !== col) {
      for (let c = col; c < n; c++) { const t = M[col * n + c]; M[col * n + c] = M[piv * n + c]; M[piv * n + c] = t; }
      const t = v[col]; v[col] = v[piv]; v[piv] = t;
    }
    const diag = M[col * n + col];
    for (let r = col + 1; r < n; r++) {
      const f = M[r * n + col] / diag;
      if (f === 0) continue;
      for (let c = col; c < n; c++) M[r * n + c] -= f * M[col * n + c];
      v[r] -= f * v[col];
    }
  }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = v[r];
    for (let c = r + 1; c < n; c++) s -= M[r * n + c] * x[c];
    x[r] = s / M[r * n + r];
  }
  return x;
}

/*
 * fitTexel({ X, y, count, w0, scales, bounds, lambda, k, maxIter, valX, valY, valCount })
 *   X: Float32Array | Float64Array of count * P features (rows)
 *   w0: starting weights (also the regularisation target)
 *   scales: characteristic magnitude per parameter (regularisation scale)
 *   bounds: [{lo, hi}] per parameter
 * Keeps the iterate with the best validation log-loss (or train loss without validation).
 */
export function fitTexel(opts) {
  const { X, y, count, w0, scales, bounds, k = SIGMOID_K } = opts;
  const lambda = opts.lambda === undefined ? 20 : opts.lambda;
  const maxIter = opts.maxIter === undefined ? 14 : opts.maxIter;
  const P = w0.length;
  const hasVal = !!(opts.valX && opts.valY && opts.valCount > 0);
  let w = Array.from(w0);
  const history = [];
  const regC = new Float64Array(P);
  for (let j = 0; j < P; j++) regC[j] = lambda / (scales[j] * scales[j]);

  function record(iter) {
    const item = { iter, trainLoss: logLoss(w, X, y, count, k), trainMse: scoreMse(w, X, y, count, k) };
    if (hasVal) {
      item.valLoss = logLoss(w, opts.valX, opts.valY, opts.valCount, k);
      item.valMse = scoreMse(w, opts.valX, opts.valY, opts.valCount, k);
    }
    history.push(item);
    return item;
  }

  let best = record(0), bestW = w.slice();
  for (let iter = 1; iter <= maxIter; iter++) {
    const g = new Float64Array(P), H = new Float64Array(P * P);
    for (let i = 0; i < count; i++) {
      const off = i * P;
      let dot = 0;
      for (let j = 0; j < P; j++) dot += w[j] * X[off + j];
      const p = sigmoid(k * dot), r = p - y[i], wt = p * (1 - p) * k * k;
      for (let a = 0; a < P; a++) {
        const xa = X[off + a];
        if (xa === 0) continue;
        g[a] += k * r * xa;
        const wx = wt * xa, row = a * P;
        for (let b = a; b < P; b++) H[row + b] += wx * X[off + b];
      }
    }
    for (let a = 0; a < P; a++) {
      g[a] += regC[a] * (w[a] - w0[a]);
      H[a * P + a] += regC[a] + 1e-9;
      for (let b = 0; b < a; b++) H[a * P + b] = H[b * P + a];
    }
    const step = solveLinear(H, g, P);
    if (!step) break;
    let maxMove = 0;
    const next = w.slice();
    for (let j = 0; j < P; j++) {
      let v = w[j] - step[j];
      if (v < bounds[j][0]) v = bounds[j][0]; else if (v > bounds[j][1]) v = bounds[j][1];
      const mv = Math.abs(v - w[j]);
      if (mv > maxMove) maxMove = mv;
      next[j] = v;
    }
    w = next;
    const item = record(iter);
    const key = hasVal ? 'valLoss' : 'trainLoss';
    if (item[key] < best[key]) { best = item; bestW = w.slice(); }
    if (maxMove < 1e-7) break;
  }
  return { weights: bestW, bestIter: best.iter, history, bestTrainLoss: best.trainLoss, bestValLoss: hasVal ? best.valLoss : null };
}
