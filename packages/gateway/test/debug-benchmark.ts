// Debug: check what compile returns for mandatory overflow
import { compile } from "../src/core/context/index.ts";
import { createDataPlaneAdapters } from "../src/core/adapters/data-plane.ts";

const tok = { estimate: (t: string) => Math.ceil(t.length / 4) };

// Create a scenario that should trigger mandatory overflow
const sessions = {
  get: (id: string) => ({
    id: "test-session",
    title: "test",
    entries: [
      { seq: 0, ts: Date.now(), from: "user", kind: "chat", data: { role: "user", text: "x".repeat(100) } },
      { seq: 1, ts: Date.now(), from: "assistant", kind: "summary", data: { text: "x".repeat(200) } },
    ],
  }),
  list: () => [{ id: "test-session", title: "test", entries: [] }],
} as any;

const memory = {
  search: () => [],
} as any;

const grants = {
  list: () => [
    { deviceId: "local", tool: "exec", createdAt: Date.now() },
    { deviceId: "local", tool: "fs.read", createdAt: Date.now() },
    { deviceId: "local", tool: "fs.write", createdAt: Date.now() },
  ],
  check: () => true,
} as any;

const adapters = createDataPlaneAdapters({
  sessions,
  sessionId: "test-session",
  memory,
  grants,
  devices: () => [],
  host: () => ({ platform: "linux", arch: "x64", hostname: "test" }),
});

const result = await compile(
  { now: new Date().toISOString(), requiredKinds: ["mission", "grant"] },
  { maxTokens: 10 }, // Very small budget
  {
    sources: adapters.sources,
    memory: adapters.memory,
    tokenizer: tok,
    trustedOrigins: adapters.trustedOrigins,
  },
);

console.log("Result ok:", result.ok);
console.log("Result status:", result.status);
if (!result.ok) {
  console.log("Errors:", result.errors);
  console.log("Omissions:", result.omissions);
}
