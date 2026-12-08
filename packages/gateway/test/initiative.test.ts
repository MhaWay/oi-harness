import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InitiativeRuntime, type Signal, type Watch } from "../src/initiative.ts";

function makeRig() {
  const dir = mkdtempSync(join(tmpdir(), "oh-init-"));
  const woke: { id: string; text: string }[] = [];
  const fired: string[] = [];
  const skipped: string[] = [];
  const rt = new InitiativeRuntime({
    storeDir: dir,
    chat: async (sessionId, message) => { woke.push({ id: sessionId, text: message }); return { text: "ok" }; },
    notify: async () => true,
    send: async () => ({ ok: true }),
    isBusy: () => false,
    broadcast: () => {},
    audit: (event, meta) => { if (event === "initiative.fire") fired.push(String(meta.dot)); if (event === "initiative.skip") skipped.push(String(meta.watch)); },
    log: () => {},
  });
  return { dir, rt, woke, fired, skipped };
}

export async function initiativeEngine(): Promise<void> {
  // 1. create + list + persist + reload
  {
    const { dir, rt } = makeRig();
    const w = rt.create({ dotSessionId: "dot1", label: "watcher", observes: ["notification"], remit: "j-r" });
    if (!w.id) throw new Error("no id");
    if (rt.list().length !== 1) throw new Error("list wrong");
    // reload into a fresh runtime
    const woke2: string[] = [];
    const rt2 = new InitiativeRuntime({ storeDir: dir, chat: async (id) => { woke2.push(id); return { text: "" }; }, notify: async () => true, send: async () => ({}), isBusy: () => false, broadcast: () => {}, log: () => {} });
    rt2.load();
    if (rt2.list().length !== 1) throw new Error("reload lost watches");
    rmSync(dir, { recursive: true, force: true });
  }
  // 2. emit matching a watch -> judge (remit keyword) -> wake dot
  {
    const { rt, woke, fired } = makeRig();
    rt.create({ dotSessionId: "dotA", observes: ["notification"], remit: "sm121a patch" });
    rt.emit({ kind: "notification", ts: Date.now(), text: "J-R ported your SM121a patch to Spark", source: "github" });
    await new Promise((r) => setTimeout(r, 20));
    if (woke.length !== 1) throw new Error("expected 1 wake, got " + woke.length);
    if (!woke[0].text.includes("sm121a") && !woke[0].text.toLowerCase().includes("sm121a")) throw new Error("wake text missing signal: " + woke[0].text);
    if (fired.length !== 1) throw new Error("expected fire audit");
  }
  // 3. remit keyword NOT matched -> skip, no wake
  {
    const { rt, woke, skipped } = makeRig();
    rt.create({ dotSessionId: "dotB", observes: ["notification"], remit: "calendar meeting" });
    rt.emit({ kind: "notification", ts: Date.now(), text: "a random unrelated ping about vllm" });
    await new Promise((r) => setTimeout(r, 20));
    if (woke.length !== 0) throw new Error("expected no wake on irrelevant signal");
    if (skipped.length !== 1) throw new Error("expected skip audit");
  }
  // 4. disabled watch -> no fire
  {
    const { rt, woke } = makeRig();
    const w = rt.create({ dotSessionId: "dotC", observes: ["notification"], remit: "" });
    rt.setEnabled(w.id, false);
    rt.emit({ kind: "notification", ts: Date.now(), text: "anything" });
    await new Promise((r) => setTimeout(r, 20));
    if (woke.length !== 0) throw new Error("disabled watch fired");
  }
  // 5. empty remit -> always relevant
  {
    const { rt, woke } = makeRig();
    rt.create({ dotSessionId: "dotD", observes: ["device"], remit: "" });
    rt.emit({ kind: "device", ts: Date.now(), text: "device connected" });
    await new Promise((r) => setTimeout(r, 20));
    if (woke.length !== 1) throw new Error("empty remit should always wake");
  }
  // 6b. gateway emit handler must unwrap {signal:{...}} envelope
  {
    const { dir, rt } = makeRig();
    rt.create({ dotSessionId: 'dotS', observes: ['manual'], remit: 'spark' });
    // mimic the RPC handler: unwrap p.signal when present
    const p = { signal: { kind: 'manual', text: 'the spark patch landed' } };
    const sg = (p && p.signal && typeof p.signal === 'object') ? p.signal : p;
    rt.emit({ kind: sg.kind, ts: Date.now(), text: String(sg.text ?? ''), source: sg.source ? String(sg.source) : undefined, meta: sg.meta });
    await new Promise((r) => setTimeout(r, 20));
    if (woke.length !== 1) throw new Error('envelope unwrap failed: woke=' + woke.length);
  }
  // 6. wrong observe kind -> no match
  {
    const { rt, woke } = makeRig();
    rt.create({ dotSessionId: "dotE", observes: ["alert"], remit: "" });
    rt.emit({ kind: "notification", ts: Date.now(), text: "x" });
    await new Promise((r) => setTimeout(r, 20));
    if (woke.length !== 0) throw new Error("non-observed kind should not wake");
  }
}
