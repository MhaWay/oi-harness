# Dynamic Engram experiment

Opt in on a single-writer OI host running Node 24. Use an absolute path on a
private local SSD, e.g. export OI_ENGRAM_SSD=/mnt/nvme/oi-engram before starting
the gateway. Check the mount with findmnt -T first. Unset and restart to disable.
The path selects storage, it cannot guarantee physical SSD placement. Treat the
entire directory including WAL, hashes and hidden vectors as private user data.
Use encrypted storage. Never commit generated databases.

## Data path

MemoryStore keeps its JSON and in-memory records. Existing memory_add, update,
forget and search restrictions still apply. The SQLite postings and evidence
are separate per canonical memory directory. Startup reconciles the index from
JSON. Removing the index while stopped loses feedback, not facts. On an index
write failure the store warns and disables indexing until restart. Initialization
errors propagate. BM25 still scans the authorized pool. This is not a bounded
RAM replacement for the canonical store. SQLite page cache target is 8 MiB per
connection, OS page cache is separate. Synchronous lookups can delay the event
loop. Benchmark before enabling on a high volume server.

Features cover the first 4096 UTF-16 units and 128 words. Word uni/bi/trigrams
and character four-grams contribute 35% of the fused score, with a smoothed
success ratio from host feedback. No training corpus required. No agent tool
can attest its own success. After checking independent evidence the trusted
host can call store.engramOutcome(id, evidenceId, success). Replays are
idempotent. Opposite verdicts on the same evidence throw. This is advisory
ranking only. The gateway does not automatically infer verdicts from tool ACKs.

## Neural path (offline, optional)

Use a private SSD path outside the repo. Install NumPy and PyTorch in an isolated
environment. In a trusted host obtain store.engramCandidates(subject, query,
allowedByCurrentPolicy) immediately before each request. Pass these IDs over
a trusted local boundary to the Python worker. Neither subject nor IDs may come
from model output. Use a separate scope per store, principal and access-policy
epoch. Rebuild on revocation, forgetting, model or tokenizer changes. Do not
reuse a projection trained on revoked data. The adapter has no access to OI
policy and cannot enforce this on its own.

From experiments/engram, with exclusive access to a frozen eval-mode model:

    from adapter import Adapter, consolidate, recall
    bank = Adapter("/mnt/nvme/private/layer.db", revision, layer_index, width, latent)
    consolidate(bank, scope, layer, examples)
    result = recall(bank, scope, live_ids, layer, device, generate)
    bank.db.close()

Each example is (immutable_memory_id, embedding, bare_forward, teacher_forward).
Supply a consistent semantic encoder for embeddings. Both callables run one
prompt ending in the same suffix, the teacher includes verified evidence.
Consolidation replaces one scope snapshot. Ridge regression maps embeddings
to teacher minus bare final hidden states. At request start up to 64 keys and
projected values are prefetched from SSD. Each position selects by cosine
similarity above 0.8 and applies a residual gated at 0.2 maximum. No disk reads
in the hook. Do not share KV or prefix caches across snapshots or principals.
Only eager tensor-output layers [1, tokens, hidden] are supported. No vLLM
continuous batching, CUDA graph, DFlash or production model integration yet.
No pretrained weights or live gateway-to-worker transport are included.

## Reproduce

    node --test packages/core/test/engram.test.ts
    OMP_NUM_THREADS=1 python experiments/engram/test_adapter.py

The transformer test measures movement toward a teacher activation on the
training example. It cannot establish generalization or answer quality.
Before production measure held-out task accuracy, false recall, concurrent
isolation, cold and warm SSD latency, peak memory and voice latency on GB10.
