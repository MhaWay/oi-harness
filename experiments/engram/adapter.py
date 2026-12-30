"""Offline experiment. One frozen model revision and layer per bank."""
import sqlite3
from contextlib import nullcontext
from pathlib import Path
import numpy as np


def vector(x, width):
    x = np.asarray(x, dtype="<f4")
    if x.shape != (width,) or not np.isfinite(x).all():
        raise ValueError("invalid vector")
    return x


class Adapter:
    def __init__(self, path, revision, layer, hidden, latent):
        path = Path(path)
        if not path.is_absolute() or not revision or min(hidden, latent) < 1:
            raise ValueError("invalid bank")
        self.db = sqlite3.connect(path)
        self.db.execute("PRAGMA cache_size=-8192")
        self.db.execute("PRAGMA journal_mode=WAL")
        self.bank = repr((revision, layer, hidden, latent))
        self.hidden, self.latent = hidden, latent
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS pairs(
              bank TEXT, scope TEXT, fact TEXT, k BLOB, v BLOB,
              PRIMARY KEY(bank,scope,fact)) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS projections(
              bank TEXT, scope TEXT, weights BLOB,
              PRIMARY KEY(bank,scope)) WITHOUT ROWID;
        """)

    def learn(self, scope, fact, activation, embedding):
        if not scope or not fact:
            raise ValueError("missing binding")
        k = vector(activation, self.hidden)
        norm = np.linalg.norm(k)
        if not 0 < norm < np.inf:
            raise ValueError("invalid key")
        v = vector(embedding, self.latent)
        with (nullcontext() if self.db.in_transaction else self.db):
            self.db.execute("INSERT INTO pairs VALUES(?,?,?,?,?)",
                            (self.bank, scope, fact, (k / norm).tobytes(), v.tobytes()))

    def fit(self, scope, embeddings, residuals, ridge=0.01):
        """Learn a regularized projection from verified training pairs."""
        x = np.stack([vector(v, self.latent) for v in embeddings]).astype(float)
        y = np.stack([vector(v, self.hidden) for v in residuals]).astype(float)
        if not scope or not ridge > 0 or len(x) != len(y):
            raise ValueError("invalid training set")
        w = np.linalg.solve(x.T @ x + ridge * np.eye(self.latent), x.T @ y).astype("<f4")
        if not np.isfinite(w).all():
            raise ValueError("invalid projection")
        with (nullcontext() if self.db.in_transaction else self.db):
            self.db.execute("INSERT OR REPLACE INTO projections VALUES(?,?,?)",
                            (self.bank, scope, w.tobytes()))

    def prefetch(self, scope, authorized_ids):
        """Take only live IDs from a trusted host for this request. No SQL inside forward."""
        if not scope or len(authorized_ids) > 64:
            raise ValueError("invalid request")
        row = self.db.execute("SELECT weights FROM projections WHERE bank=? AND scope=?",
                              (self.bank, scope)).fetchone()
        if not row:
            return None
        weights = np.frombuffer(row[0], "<f4").reshape(self.latent, self.hidden)
        keys, values = [], []
        for fact in authorized_ids:
            pair = self.db.execute("SELECT k,v FROM pairs WHERE bank=? AND scope=? AND fact=?",
                                   (self.bank, scope, fact)).fetchone()
            if pair:
                keys.append(np.frombuffer(pair[0], "<f4"))
                values.append(np.frombuffer(pair[1], "<f4"))
        if keys:
            return np.stack(keys), np.stack(values) @ weights


def inject(h, batch):
    if batch is None:
        return h
    keys, deltas = batch
    q = np.asarray(h, dtype=np.float32)
    scores = (q / np.maximum(np.linalg.norm(q, axis=-1, keepdims=True), 1e-8)) @ keys.T
    gate = np.clip(scores.max(axis=-1, keepdims=True) - 0.8, 0, 0.2)
    return q + gate * deltas[scores.argmax(axis=-1)]


def torch_hook(batch, device):
    """Single request, tensor-output layer only. Remove hook before reusing the model."""
    import torch
    if batch is None:
        return lambda module, args, h: h
    keys, deltas = [torch.tensor(a, device=device) for a in batch]

    def forward(module, args, h):
        if h.ndim != 3 or h.shape[0] != 1:
            raise ValueError("expected one isolated sequence")
        scores = torch.nn.functional.normalize(h.float(), dim=-1) @ keys.T
        best, ix = scores.max(dim=-1)
        gate = (best - 0.8).clamp(0, 0.2).unsqueeze(-1)
        return h + (gate * deltas[ix]).to(h.dtype)
    return forward


def capture(layer, run):
    """Capture final prompt state from one eager forward pass, without generation."""
    import torch
    states = []

    def save(module, args, h):
        if not isinstance(h, torch.Tensor) or h.ndim != 3 or h.shape[0] != 1:
            raise ValueError("expected one isolated sequence")
        states.append(h[0, -1].detach().float().cpu().numpy().copy())

    handle = layer.register_forward_hook(save)
    try:
        with torch.inference_mode():
            run()
    finally:
        handle.remove()
    if len(states) != 1:
        raise ValueError("expected one layer visit")
    return states[0]


def consolidate(adapter, scope, layer, examples):
    """Each example supplies two callables ending in the same query suffix.
    Fit on the whole active verified set for this scope. Replace the snapshot atomically.
    """
    training, targets, pending = [], [], []
    for fact, embedding, bare, teacher in examples:
        key = capture(layer, bare)
        target = capture(layer, teacher) - key
        training.append(embedding)
        targets.append(target)
        pending.append((fact, key, embedding))
    with adapter.db:
        adapter.db.execute("DELETE FROM pairs WHERE bank=? AND scope=?", (adapter.bank, scope))
        adapter.fit(scope, training, targets)
        for fact, key, embedding in pending:
            adapter.learn(scope, fact, key, embedding)


def recall(adapter, scope, authorized_ids, layer, device, run):
    """Exclusive model access required. Do not mix requests or reuse KV across scopes."""
    import torch
    batch = adapter.prefetch(scope, authorized_ids)
    handle = layer.register_forward_hook(torch_hook(batch, device))
    try:
        with torch.inference_mode():
            return run()
    finally:
        handle.remove()
