#!/usr/bin/env python3
"""Train the NNUE-style evaluation network on self-play data.

    python training/train_nnue.py --epochs 24 --install

Reads training/data/train.bin + val.bin (see training/gen-worker.mjs), fits
the HalfKP perspective network with PyTorch (CPU is enough), compares it to
the handcrafted evaluation on the held-out set, and writes

    training/out/nnue-model.json   weights + metadata (base64 typed arrays)
    training/out/nnue-weights.js   browser script (globalThis.ChessNNUEWeights)
    training/out/train-report.json metrics

With --install the browser script is also copied to js/nnue-weights.js.
"""
import argparse
import base64
import json
import os
import sys
import time

import numpy as np
import torch
import torch.nn.functional as F

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RECORD_BYTES = 128
MAX_ACTIVE = 30
FEATURES = 64 * 10 * 64  # 40,960 per perspective
CP_SCALE = 400.0         # logistic: P(win) = sigmoid(cp / 400)


# ----------------------------------------------------------------------------
# data
# ----------------------------------------------------------------------------
def load_records(path):
    raw = np.fromfile(path, dtype=np.uint8)
    n = raw.size // RECORD_BYTES
    raw = raw[: n * RECORD_BYTES].reshape(n, RECORD_BYTES)
    stm = raw[:, 0].astype(np.int64)          # 0 white to move, 1 black to move
    result = raw[:, 1].astype(np.int64)       # 0 white loss, 1 draw, 2 white win
    classic = raw[:, 2:4].copy().view("<i2").reshape(n).astype(np.float32)  # stm POV
    search = raw[:, 126:128].copy().view("<i2").reshape(n).astype(np.float32)  # stm POV, depth-limited search teacher
    nW = raw[:, 4].astype(np.int64)
    nB = raw[:, 5].astype(np.int64)
    idsW = raw[:, 6:66].copy().view("<u2").reshape(n, MAX_ACTIVE).astype(np.int64)
    idsB = raw[:, 66:126].copy().view("<u2").reshape(n, MAX_ACTIVE).astype(np.int64)
    idx = np.arange(MAX_ACTIVE)[None, :]
    y_white = result.astype(np.float32) / 2.0  # 0, 0.5, 1
    return {
        "n": n,
        "stm": stm,
        "idsW": idsW, "idsB": idsB,
        "maskW": idx < nW[:, None], "maskB": idx < nB[:, None],
        "y_white": y_white,
        "y_stm": np.where(stm == 1, 1.0 - y_white, y_white).astype(np.float32),
        "classic_white": np.where(stm == 1, -classic, classic).astype(np.float32),
        "classic_stm": classic,
        "search_stm": search,
        "search_white": np.where(stm == 1, -search, search).astype(np.float32),
    }


def load_many(spec):
    """Load one .bin file, or a comma-separated list of them (e.g. normal + handicap games)."""
    files = [f.strip() for f in spec.split(",") if f.strip()]
    parts = [load_records(f) for f in files]
    if len(parts) == 1:
        return parts[0]
    out = {}
    for k in ("stm", "idsW", "idsB", "maskW", "maskB", "y_white", "y_stm", "classic_white",
              "classic_stm", "search_stm", "search_white"):
        out[k] = np.concatenate([p[k] for p in parts], axis=0)
    out["n"] = int(out["stm"].shape[0])
    return out


def target_prob(d, mode, mix_search, mix_classic, mix_outcome):
    """Training probability target (side-to-move POV) for the logistic loss."""
    if mode == "outcome":
        return d["y_stm"].astype(np.float32)
    p_search = (1.0 / (1.0 + np.exp(-d["search_stm"] / CP_SCALE))).astype(np.float32)
    if mode == "search":
        return p_search
    p_classic = (1.0 / (1.0 + np.exp(-d["classic_stm"] / CP_SCALE))).astype(np.float32)
    if mode == "classic":
        return p_classic
    wsum = max(1e-6, mix_search + mix_classic + mix_outcome)
    p = (mix_search * p_search + mix_classic * p_classic + mix_outcome * d["y_stm"]) / wsum
    return p.astype(np.float32)


def metrics(cp, y):
    z = torch.from_numpy(np.asarray(cp, dtype=np.float32)) / CP_SCALE
    yt = torch.from_numpy(np.asarray(y, dtype=np.float32))
    loss = F.binary_cross_entropy_with_logits(z, yt).item()
    p = torch.sigmoid(z)
    mse = ((p - yt) ** 2).mean().item()
    return loss, mse


def cp_target(d, mode, mix_search, mix_classic):
    """Continuous centipawn target (side-to-move POV) for the MSE distillation loss."""
    if mode == "search":
        return d["search_stm"].astype(np.float32)
    if mode == "classic":
        return d["classic_stm"].astype(np.float32)
    if mode == "outcome":
        return (np.where(d["y_stm"] > 0.5, 1.0, np.where(d["y_stm"] < 0.5, -1.0, 0.0)) * CP_SCALE).astype(np.float32)
    w = max(1e-6, mix_search + mix_classic)
    return ((mix_search * d["search_stm"] + mix_classic * d["classic_stm"]) / w).astype(np.float32)


def rmse(a, b):
    a = np.asarray(a, dtype=np.float64)
    b = np.asarray(b, dtype=np.float64)
    return float(np.sqrt(np.mean((a - b) ** 2)))


# ----------------------------------------------------------------------------
# model
# ----------------------------------------------------------------------------
def make_model(hidden, h1, h2, residual=False):
    model = torch.nn.Module()
    model.emb_w = torch.nn.Embedding(FEATURES, hidden)
    model.emb_b = torch.nn.Embedding(FEATURES, hidden)
    model.w1 = torch.nn.Linear(2 * hidden, h1)
    model.w2 = torch.nn.Linear(h1, h2)
    model.w3 = torch.nn.Linear(h2, 1)
    torch.nn.init.normal_(model.emb_w.weight, mean=0.0, std=0.02)
    torch.nn.init.normal_(model.emb_b.weight, mean=0.0, std=0.02)
    # the last layer emits centipawns (output gain = CP_SCALE), so it must be able to
    # produce hundreds of cp from the start; the default tiny init learns too slowly
    if residual:
        # residual mode: the network starts at zero so training begins exactly at the handcrafted eval
        torch.nn.init.zeros_(model.w3.weight)
    else:
        torch.nn.init.normal_(model.w3.weight, mean=0.0, std=1.0)
    torch.nn.init.zeros_(model.w3.bias)

    def forward(idsW, maskW, idsB, maskB, stm, pdrop=0.0, base=None):
        if pdrop > 0.0:
            # feature dropout: hides a random subset of active inputs, a cheap regularizer
            # against memorising specific piece placements of the small self-play set
            maskW = maskW & (torch.rand(maskW.shape, device=maskW.device) >= pdrop)
            maskB = maskB & (torch.rand(maskB.shape, device=maskB.device) >= pdrop)
        ew = (model.emb_w(idsW) * maskW.unsqueeze(-1)).sum(dim=1)
        eb = (model.emb_b(idsB) * maskB.unsqueeze(-1)).sum(dim=1)
        x = torch.cat([ew, eb], dim=1)
        swapped = torch.cat([eb, ew], dim=1)
        x = torch.where(stm.unsqueeze(-1), swapped, x)  # side to move first
        h = torch.clamp(model.w1(x), 0.0, 1.0)
        h = torch.clamp(model.w2(h), 0.0, 1.0)
        out = model.w3(h).squeeze(-1) * CP_SCALE  # cp, side-to-move POV (output gain keeps gradients O(1))
        if residual:
            out = out + base  # handcrafted eval (stm POV) + learned correction
        return out

    model.forward = forward
    return model


def to_tensors(data, keys=("idsW", "maskW", "idsB", "maskB", "stm", "y_stm", "classic_stm")):
    out = {}
    for k in keys:
        v = data[k]
        if k in ("idsW", "idsB"):
            out[k] = torch.from_numpy(np.ascontiguousarray(v))
        elif k in ("maskW", "maskB", "stm"):
            out[k] = torch.from_numpy(np.ascontiguousarray(v.astype(bool)))
        else:
            out[k] = torch.from_numpy(np.ascontiguousarray(v.astype(np.float32)))
    return out


def predict_cp(model, tensors, n, batch=4096):
    outs = []
    with torch.no_grad():
        for i in range(0, n, batch):
            j = min(n, i + batch)
            outs.append(model(tensors["idsW"][i:j], tensors["maskW"][i:j], tensors["idsB"][i:j], tensors["maskB"][i:j], tensors["stm"][i:j],
                              base=tensors["classic_stm"][i:j]))
    return torch.cat(outs).numpy()


# ----------------------------------------------------------------------------
# export helpers
# ----------------------------------------------------------------------------
def b64(arr):
    return base64.b64encode(np.ascontiguousarray(arr).tobytes()).decode("ascii")


def forward_numpy(ew, eb, w1, b1, w2, b2, w3, b3, idsW, maskW, idsB, maskB, stm, batch=4096, base=None):
    n = len(stm)
    h = ew.shape[1]
    out = np.empty(n, dtype=np.float32)
    for i in range(0, n, batch):
        j = min(n, i + batch)
        aW = (ew[idsW[i:j]] * maskW[i:j][..., None]).sum(axis=1)
        aB = (eb[idsB[i:j]] * maskB[i:j][..., None]).sum(axis=1)
        x = np.concatenate([aW, aB], axis=1)
        sw = np.concatenate([aB, aW], axis=1)
        x = np.where(stm[i:j][:, None], sw, x)
        z = np.clip(x @ w1.T + b1, 0.0, 1.0)
        z = np.clip(z @ w2.T + b2, 0.0, 1.0)
        out[i:j] = (z @ w3 + b3).reshape(-1)  # w3/b3 passed here are already scaled by CP_SCALE
        if base is not None:
            out[i:j] += base[i:j]
    return out


def feats_from_fen(fen, persp):
    """Independent Python implementation of the HalfKP feature ids (parity check)."""
    parts = fen.split()
    rows = parts[0].split("/")
    pieces = []
    for ri, row in enumerate(rows):
        rank = 7 - ri
        file = 0
        for ch in row:
            if ch.isdigit():
                file += int(ch)
                continue
            color = 0 if ch.isupper() else 1
            t = "PNBRQK".index(ch.upper()) + 1
            pieces.append((rank * 8 + file, color, t))
            file += 1
    king = [i for (i, c, t) in pieces if t == 6 and c == persp][0]
    base = king * 640
    ids = []
    for (i, c, t) in sorted(pieces, key=lambda x: x[0]):
        if t == 6:
            continue
        ids.append(base + (c * 5 + (t - 1)) * 64 + i)
    return ids


def export(model, args, meta, train_path, parity_fens, parity_classic=None):
    sd = {k: v.detach().cpu().numpy() for k, v in model.state_dict().items()}
    ew = sd["emb_w.weight"].astype(np.float32)
    eb = sd["emb_b.weight"].astype(np.float32)
    mx = float(max(np.abs(ew).max(), np.abs(eb).max()))
    scale = mx / 32767.0 if mx > 0 else 1.0
    qW = np.clip(np.rint(ew / scale), -32768, 32767).astype("<i2")
    qB = np.clip(np.rint(eb / scale), -32768, 32767).astype("<i2")
    dW = qW.astype(np.float32) * scale
    dB = qB.astype(np.float32) * scale
    w1 = sd["w1.weight"].astype("<f4"); b1 = sd["w1.bias"].astype("<f4")
    w2 = sd["w2.weight"].astype("<f4"); b2 = sd["w2.bias"].astype("<f4")
    # fold the output gain (CP_SCALE) into the last layer so the browser sees plain centipawns
    w3 = (sd["w3.weight"].astype(np.float32) * CP_SCALE).astype("<f4").reshape(-1)
    b3 = (sd["w3.bias"].astype(np.float32) * CP_SCALE).astype("<f4").reshape(1)

    doc = {
        "v": 1, "featureCount": FEATURES,
        "hidden": args.hidden, "hidden1": args.h1, "hidden2": args.h2,
        "residual": bool(getattr(args, "residual", False)),
        "embScale": scale,
        "embWhite": b64(qW), "embBlack": b64(qB),
        "w1": b64(w1), "b1": b64(b1), "w2": b64(w2), "b2": b64(b2), "w3": b64(w3), "b3": b64(b3),
        "meta": meta,
    }

    parity = []
    for fen in parity_fens:
        parts = fen.split()
        stm = 0 if parts[1] == "w" else 1
        iW = np.array([feats_from_fen(fen, 0)], dtype=np.int64)
        iB = np.array([feats_from_fen(fen, 1)], dtype=np.int64)
        mW = np.ones_like(iW, dtype=bool); mB = np.ones_like(iB, dtype=bool)
        base = None
        if getattr(args, "residual", False):
            base = np.array([float((parity_classic or {}).get(fen, 0.0))], dtype=np.float32)
        cp = forward_numpy(dW, dB, w1.astype(np.float32), b1, w2.astype(np.float32), b2, w3.reshape(-1, 1), float(b3[0]),
                           iW, mW, iB, mB, np.array([stm], dtype=bool), base=base)
        parity.append({"fen": fen, "cp": round(float(cp[0]), 3)})

    return doc, (dW, dB, w1.astype(np.float32), b1, w2.astype(np.float32), b2, w3.reshape(-1, 1), float(b3[0])), parity


# ----------------------------------------------------------------------------
# main
# ----------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser(description="Train the NNUE-style evaluation network.")
    ap.add_argument("--train", default=os.path.join(ROOT, "training", "data-v2", "train.bin"))
    ap.add_argument("--val", default=os.path.join(ROOT, "training", "data-v2", "val.bin"))
    ap.add_argument("--target", choices=["outcome", "search", "classic", "blend"], default="blend",
                    help="training target: game result, depth-limited search score (teacher), handcrafted eval, or a blend")
    ap.add_argument("--mix-search", type=float, default=0.75, help="blend weight of the search-score target")
    ap.add_argument("--mix-classic", type=float, default=0.10, help="blend weight of the handcrafted-eval target")
    ap.add_argument("--mix-outcome", type=float, default=0.15, help="blend weight of the game-result target")
    ap.add_argument("--residual", action="store_true",
                    help="learn a correction added to the handcrafted eval (network starts at zero)")
    ap.add_argument("--loss", choices=["bce", "mse"], default="bce",
                    help="bce: logistic loss on the probability target; mse: squared error on centipawns (distillation)")
    ap.add_argument("--hidden", type=int, default=32, help="embedding size per perspective")
    ap.add_argument("--h1", type=int, default=32)
    ap.add_argument("--h2", type=int, default=32)
    ap.add_argument("--epochs", type=int, default=24)
    ap.add_argument("--batch", type=int, default=1024)
    ap.add_argument("--lr", type=float, default=3e-3)
    ap.add_argument("--wd", type=float, default=1e-5, help="L2 weight decay (Adam)")
    ap.add_argument("--patience", type=int, default=8, help="early stop after N epochs without val improvement")
    ap.add_argument("--dropout", type=float, default=0.15, help="feature dropout on active inputs (train only)")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--out", default=os.path.join(ROOT, "training", "out"))
    ap.add_argument("--install", action="store_true", help="copy nnue-weights.js into js/")
    ap.add_argument("--max-seconds", type=float, default=0.0)
    args = ap.parse_args()

    t0 = time.time()
    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    torch.set_num_threads(max(1, args.threads))

    train = load_many(args.train)
    val = load_many(args.val)
    print(f"train samples {train['n']}, val samples {val['n']}, feature count {FEATURES}")
    tr = to_tensors(train)
    va = to_tensors(val)

    p_tr = torch.from_numpy(target_prob(train, args.target, args.mix_search, args.mix_classic, args.mix_outcome))
    p_va_np = target_prob(val, args.target, args.mix_search, args.mix_classic, args.mix_outcome)
    p_va = torch.from_numpy(p_va_np)
    base_out_loss, base_out_mse = metrics(val["classic_white"] / 1.0, val["y_white"])
    base_teacher_loss, _ = metrics(val["classic_stm"], p_va_np)
    base_rmse = rmse(val["classic_stm"], val["search_stm"])
    print(f"target {args.target} (search {args.mix_search} / classic {args.mix_classic} / outcome {args.mix_outcome})")
    print(f"baseline handcrafted eval: outcome log-loss {base_out_loss:.5f}  outcome MSE {base_out_mse:.5f}  "
          f"teacher log-loss {base_teacher_loss:.5f}  search RMSE {base_rmse:.1f}cp")
    use_mse = args.loss == "mse"
    if use_mse:
        t_tr_np = cp_target(train, args.target, args.mix_search, args.mix_classic)
        t_va_np = cp_target(val, args.target, args.mix_search, args.mix_classic)
        t_tr = torch.from_numpy(t_tr_np)
        print(f"loss mse -> centipawn target ({args.target}); handcrafted RMSE vs target {rmse(val['classic_stm'], t_va_np):.1f}cp")

    model = make_model(args.hidden, args.h1, args.h2, residual=args.residual)
    n_params = sum(p.numel() for p in model.parameters())
    print(f"model: hidden {args.hidden}, MLP 2x{args.hidden}->{args.h1}->{args.h2}->1, params {n_params:,}"
          + ("  [residual on top of handcrafted eval]" if args.residual else ""))
    opt = torch.optim.Adam(model.parameters(), lr=args.lr, weight_decay=args.wd)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, args.epochs), eta_min=args.lr * 0.05)

    n = train["n"]
    bs = args.batch
    hist = []
    best = {"loss": float("inf"), "epoch": 0, "state": None, "mse": None}
    bad_epochs = 0
    for epoch in range(1, args.epochs + 1):
        te = time.time()
        perm = torch.randperm(n)
        run_loss, run_n = 0.0, 0
        for i in range(0, n, bs):
            idx = perm[i:i + bs]
            out = model(tr["idsW"][idx], tr["maskW"][idx], tr["idsB"][idx], tr["maskB"][idx], tr["stm"][idx], args.dropout,
                        base=tr["classic_stm"][idx])
            if use_mse:
                loss = ((out - t_tr[idx]) ** 2).mean() / 10000.0
            else:
                loss = F.binary_cross_entropy_with_logits(out / CP_SCALE, p_tr[idx])
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
            run_loss += loss.item() * len(idx)
            run_n += len(idx)
        sched.step()
        cp_val = predict_cp(model, va, val["n"])
        v_loss, v_mse = metrics(cp_val, p_va_np)          # vs training target (model selection)
        o_loss, _ = metrics(cp_val, val["y_stm"])          # vs real game results
        s_rmse = rmse(cp_val, val["search_stm"])           # cp agreement with the search teacher
        if use_mse:
            v_loss = rmse(cp_val, t_va_np)                 # selection: RMSE against the cp target
        tr_loss = run_loss / max(1, run_n)
        improved = v_loss < best["loss"] - 1e-5
        if improved:
            best = {"loss": v_loss, "epoch": epoch, "mse": v_mse, "out": o_loss, "rmse": s_rmse,
                    "state": {k: v.detach().clone() for k, v in model.state_dict().items()}}
            bad_epochs = 0
        else:
            bad_epochs += 1
        hist.append({"epoch": epoch, "trainLogLoss": round(tr_loss, 5), "valLogLoss": round(v_loss, 5),
                     "valOutcomeLogLoss": round(o_loss, 5), "valMse": round(v_mse, 5), "searchRmse": round(s_rmse, 1),
                     "lr": round(opt.param_groups[0]["lr"], 6), "sec": round(time.time() - te, 1)})
        print(f"epoch {epoch:2d}  train {tr_loss:.5f}  val {v_loss:.5f}  outcome {o_loss:.5f}  rmse {s_rmse:.1f}cp  "
              f"lr {opt.param_groups[0]['lr']:.2e}  {time.time() - te:.1f}s{'  *' if improved else ''}", flush=True)
        if bad_epochs >= args.patience:
            print(f"early stop: no val improvement for {bad_epochs} epochs")
            break
        if args.max_seconds and (time.time() - t0) > args.max_seconds:
            print("time budget reached")
            break

    model.load_state_dict(best["state"])
    val_cp = predict_cp(model, va, val["n"])
    val_loss, val_mse = metrics(val_cp, p_va_np)
    out_loss, out_mse = metrics(val_cp, val["y_stm"])
    val_rmse = rmse(val_cp, val["search_stm"])
    classic_rmse = rmse(val_cp, val["classic_stm"])
    print(f"best epoch {best['epoch']}: teacher log-loss {val_loss:.5f} (handcrafted {base_teacher_loss:.5f})  "
          f"outcome log-loss {out_loss:.5f} (handcrafted {base_out_loss:.5f})  "
          f"search RMSE {val_rmse:.1f}cp (handcrafted {base_rmse:.1f}cp)  classic RMSE {classic_rmse:.1f}cp"
          + (f"  target RMSE {rmse(val_cp, t_va_np):.1f}cp" if use_mse else ""))

    parity_fens = []
    p_path = os.path.join(ROOT, "training", "parity_fens.txt")
    if os.path.exists(p_path):
        with open(p_path, "r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if line and not line.startswith("#"):
                    parity_fens.append(line)

    data_meta = {}
    meta_path = os.path.join(os.path.dirname(os.path.abspath(args.train.split(",")[0].strip())), "meta.json")
    if os.path.exists(meta_path):
        with open(meta_path, "r", encoding="utf-8") as fh:
            data_meta = json.load(fh)

    export_meta = {
        "trainedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "samples": {"train": train["n"], "val": val["n"]},
        "games": {"train": (data_meta.get("train") or {}).get("games"), "val": (data_meta.get("val") or {}).get("games")},
        "selfPlayDepth": (data_meta.get("config") or {}).get("depth"),
        "seed": (data_meta.get("config") or {}).get("seed"),
        "epochs": len(hist), "bestEpoch": best["epoch"],
        "target": args.target, "residual": bool(args.residual),
        "mix": {"search": args.mix_search, "classic": args.mix_classic, "outcome": args.mix_outcome},
        "hidden": args.hidden, "dropout": args.dropout, "lr": args.lr, "loss": args.loss,
        "valLogLoss": round(val_loss, 5), "valOutcomeLogLoss": round(out_loss, 5), "valMse": round(val_mse, 5),
        "searchRmse": round(val_rmse, 2), "classicRmse": round(classic_rmse, 2), "valOutcomeMse": round(out_mse, 5),
        "baselineValLogLoss": round(base_out_loss, 5), "baselineValMse": round(base_out_mse, 5),
        "baselineTeacherLogLoss": round(base_teacher_loss, 5), "baselineSearchRmse": round(base_rmse, 2),
    }

    parity_classic = None
    if args.residual:
        pc_path = os.path.join(ROOT, "training", "parity_classic.json")
        if os.path.exists(pc_path):
            with open(pc_path, "r", encoding="utf-8") as fh:
                parity_classic = json.load(fh)
            print(f"residual parity: handcrafted eval loaded for {len(parity_classic)} positions")
        else:
            print("WARNING: training/parity_classic.json missing - residual parity values will be net-only")

    doc, (dW, dB, w1f, b1f, w2f, b2f, w3f, b3f), parity = export(model, args, export_meta, args.train, parity_fens, parity_classic)

    # val loss of the *dequantized* int16 embeddings (what the browser actually runs)
    q_cp = forward_numpy(dW, dB, w1f, b1f, w2f, b2f, w3f, b3f,
                         val["idsW"], val["maskW"], val["idsB"], val["maskB"], val["stm"].astype(bool),
                         base=(val["classic_stm"] if args.residual else None))
    q_loss, q_mse = metrics(q_cp, p_va_np)
    q_out, q_out_mse = metrics(q_cp, val["y_stm"])
    q_rmse = rmse(q_cp, val["search_stm"])
    print(f"quantized (int16): teacher log-loss {q_loss:.5f}  outcome log-loss {q_out:.5f}  search RMSE {q_rmse:.1f}cp")

    os.makedirs(args.out, exist_ok=True)
    model_path = os.path.join(args.out, "nnue-model.json")
    with open(model_path, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, ensure_ascii=False)
    js_path = os.path.join(args.out, "nnue-weights.js")
    js = ("/* 체스 클럽 — 학습된 NNUE 평가 가중치. training/train_nnue.py가 자동 생성합니다. 직접 고치지 마세요. */\n"
          "(function (g) {\n  g.ChessNNUEWeights = " + json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + ";\n"
          "})(typeof globalThis !== 'undefined' ? globalThis : this);\n")
    with open(js_path, "w", encoding="utf-8") as fh:
        fh.write(js)
    parity_path = os.path.join(args.out, "parity.json")
    with open(parity_path, "w", encoding="utf-8") as fh:
        json.dump({"model": export_meta, "positions": parity}, fh, ensure_ascii=False, indent=2)

    report = {
        "config": vars(args),
        "featureCount": FEATURES, "params": n_params,
        "samples": {"train": train["n"], "val": val["n"]},
        "dataMeta": data_meta,
        "baseline": {"outcomeLogLoss": round(base_out_loss, 5), "outcomeMse": round(base_out_mse, 5),
                     "teacherLogLoss": round(base_teacher_loss, 5), "searchRmse": round(base_rmse, 2),
                     "valLogLoss": round(base_out_loss, 5), "valMse": round(base_out_mse, 5)},
        "model": {"valLogLoss": round(val_loss, 5), "valMse": round(val_mse, 5),
                  "outcomeLogLoss": round(out_loss, 5), "outcomeMse": round(out_mse, 5),
                  "searchRmse": round(val_rmse, 2),
                  "quantizedValLogLoss": round(q_loss, 5), "quantizedValMse": round(q_mse, 5),
                  "quantizedOutcomeLogLoss": round(q_out, 5), "quantizedOutcomeMse": round(q_out_mse, 5),
                  "quantizedSearchRmse": round(q_rmse, 2)},
        "bestEpoch": best["epoch"], "history": hist,
        "weightsJsBytes": os.path.getsize(js_path),
        "elapsedSec": round(time.time() - t0, 1),
    }
    with open(os.path.join(args.out, "train-report.json"), "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)

    if args.install:
        target = os.path.join(ROOT, "js", "nnue-weights.js")
        with open(target, "w", encoding="utf-8") as fh:
            fh.write(js)
        print(f"installed {os.path.relpath(target, ROOT)} ({os.path.getsize(target):,} bytes)")
    try:
        shown_out = os.path.relpath(args.out, ROOT)
    except ValueError:
        shown_out = args.out
    print(f"wrote {shown_out}/{{nnue-model.json,nnue-weights.js,parity.json,train-report.json}} in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
