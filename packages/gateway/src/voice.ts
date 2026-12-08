// Voice configuration for O-Harness: TTS (zonos3 or lfm3) + ASR (nemotron or lfm3) + realtime (lfm3).
// lfm3 batch API: POST /tts_to_audio {text} -> wav; POST /asr {audio_b64, language} -> {text}.
// zonos3 TTS API: POST /v1/audio/speech {model, input, voice, response_format} -> wav.
// nemotron ASR API: POST /v1/audio/transcriptions (multipart: file, model, language) -> {text}.
// realtime: OpenAI-Realtime-protocol ws (lfm3 :8024).
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { atomicWrite } from "@o-harness/core";
import { join } from "node:path";

export interface VoiceConfig {
  asr: { enabled: boolean; url: string; language: string; provider?: "lfm3" | "nemotron"; model?: string };
  tts: { enabled: boolean; url: string; language: string; provider?: "lfm3" | "zonos3"; model?: string; voice?: string };
  realtime: { enabled: boolean; url: string; voice: string };
  autoSpeak: boolean;
}

export function defaultVoiceConfig(): VoiceConfig {
  return {
    asr: { enabled: true, url: "http://127.0.0.1:8091", language: "auto", provider: "nemotron", model: "nemotron-asr-streaming" },
    tts: { enabled: true, url: "http://127.0.0.1:8090", language: "italian", provider: "zonos3", model: "zonos3", voice: "default_f76cf78a50cf8496" },
    realtime: { enabled: false, url: "ws://127.0.0.1:8024/", voice: "female" },
    autoSpeak: false,
  };
}

export class VoiceStore {
  #path: string;
  #cfg: VoiceConfig;
  // NOTE: no parameter properties (strip-only mode).
  constructor(dir: string) {
    this.#path = join(dir, "voice.json");
    this.#cfg = defaultVoiceConfig();
    try {
      const j = JSON.parse(readFileSync(this.#path, "utf-8"));
      const d = defaultVoiceConfig();
      this.#cfg = {
        asr: { ...d.asr, ...(j.asr || {}) },
        tts: { ...d.tts, ...(j.tts || {}) },
        realtime: { ...d.realtime, ...(j.realtime || {}) },
        autoSpeak: Boolean(j.autoSpeak),
      };
    } catch { /* first run */ }
  }
  get(): VoiceConfig { return this.#cfg; }
  save(c: Partial<VoiceConfig>): VoiceConfig {
    const cur = this.#cfg;
    this.#cfg = {
      asr: { ...cur.asr, ...(c.asr || {}) },
      tts: { ...cur.tts, ...(c.tts || {}) },
      realtime: { ...cur.realtime, ...(c.realtime || {}) },
      autoSpeak: c.autoSpeak !== undefined ? Boolean(c.autoSpeak) : this.#cfg.autoSpeak,
    };
    const dir = this.#path.substring(0, this.#path.lastIndexOf("/"));
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    atomicWrite(this.#path, JSON.stringify(this.#cfg, null, 2), 0o600);
    return this.#cfg;
  }
}

/** Synthesize via lfm3 batch API -> raw WAV bytes. */
export async function voiceTtsLfm3(url: string, text: string): Promise<Uint8Array> {
  const base = url.replace(/\/+$/, "");
  const res = await fetch(base + "/tts_to_audio", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }), signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) throw new Error("tts failed: HTTP " + res.status + " " + (await res.text().then((t) => t.slice(0, 120))));
  return new Uint8Array(await res.arrayBuffer());
}

/** Synthesize via zonos3 OpenAI-compatible API -> raw WAV bytes. */
export async function voiceTtsZonos3(url: string, text: string, model: string, voice: string): Promise<Uint8Array> {
  const base = url.replace(/\/+$/, "");
  const res = await fetch(base + "/v1/audio/speech", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, input: text, voice, response_format: "wav" }), signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) throw new Error("zonos3 tts failed: HTTP " + res.status + " " + (await res.text().then((t) => t.slice(0, 120))));
  return new Uint8Array(await res.arrayBuffer());
}

/** Synthesize via configured TTS provider (lfm3 or zonos3) -> raw WAV bytes. */
export async function voiceTts(cfg: VoiceConfig["tts"], text: string): Promise<Uint8Array> {
  const provider = cfg.provider || "lfm3";
  if (provider === "zonos3") {
    return voiceTtsZonos3(cfg.url, text, cfg.model || "zonos3", cfg.voice || "default_f76cf78a50cf8496");
  }
  return voiceTtsLfm3(cfg.url, text);
}

/** Transcribe via lfm3 batch API -> text. */
export async function voiceAsrLfm3(url: string, audioB64: string, language: string): Promise<string> {
  const base = url.replace(/\/+$/, "");
  const res = await fetch(base + "/asr", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ audio_b64: audioB64, language }), signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error("asr failed: HTTP " + res.status + " " + (await res.text().then((t) => t.slice(0, 120))));
  const j = (await res.json()) as { text?: string };
  return String(j.text ?? "");
}

/** Transcribe via nemotron OpenAI-compatible API (multipart) -> text. */
export async function voiceAsrNemotron(url: string, audioB64: string, language: string, model?: string): Promise<string> {
  const base = url.replace(/\/+$/, "");
  const bytes = Buffer.from(audioB64, "base64");
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: "audio/wav" }), "audio.wav");
  form.append("model", model || "nemotron-asr-streaming");
  form.append("language", language || "auto");
  const res = await fetch(base + "/v1/audio/transcriptions", {
    method: "POST", body: form, signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error("nemotron asr failed: HTTP " + res.status + " " + (await res.text().then((t) => t.slice(0, 120))));
  const j = (await res.json()) as { text?: string };
  return String(j.text ?? "");
}

/** Transcribe via configured ASR provider (lfm3 or nemotron) -> text. */
export async function voiceAsr(cfg: VoiceConfig["asr"], audioB64: string, language?: string): Promise<string> {
  const provider = cfg.provider || "lfm3";
  const lang = language || cfg.language || "auto";
  if (provider === "nemotron") {
    return voiceAsrNemotron(cfg.url, audioB64, lang, cfg.model);
  }
  return voiceAsrLfm3(cfg.url, audioB64, lang);
}

/** Probe voice services: batch /health + realtime ws handshake. */
export async function voiceProbe(cfg: VoiceConfig): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  try {
    const r = await fetch(cfg.tts.url.replace(/\/+$/, "") + "/health", { signal: AbortSignal.timeout(4000) });
    out.tts = { ok: r.ok, provider: cfg.tts.provider || "lfm3", ...(r.ok ? (await r.json() as object) : {}) };
  } catch (e) { out.tts = { ok: false, error: String(e) }; }
  try {
    const r = await fetch(cfg.asr.url.replace(/\/+$/, "") + "/health", { signal: AbortSignal.timeout(4000) });
    out.asr = { ok: r.ok, provider: cfg.asr.provider || "lfm3", ...(r.ok ? (await r.json() as object) : {}) };
  } catch (e) { out.asr = { ok: false, error: String(e) }; }
  if (cfg.realtime.enabled) {
    try {
      const { default: WS } = await import("ws") as { default: unknown };
      const W = WS as new (u: string) => { on: (e: string, f: () => void) => void; close: () => void };
      out.realtime = await new Promise((resolve) => {
        const w = new W(cfg.realtime.url);
        const t = setTimeout(() => { try { w.close(); } catch { /* noop */ } resolve({ ok: false, error: "timeout" }); }, 4000);
        w.on("open", () => { clearTimeout(t); w.close(); resolve({ ok: true }); });
        w.on("error", (e: unknown) => { clearTimeout(t); resolve({ ok: false, error: String(e) }); });
      });
    } catch (e) { out.realtime = { ok: false, error: String(e) }; }
  }
  return out;
}
