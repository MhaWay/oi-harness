// SPEC-E001 / CONTRACT-FREEZE-E001 — Tranche E (Multichannel Integration) — S-C.
// TELEGRAM PLUGIN ENTRY — the frozen plugin shape (OHarnessPlugin,
// @o-harness/core: { name, setup(api), teardown? }; the gateway loads plugins
// from config.plugins through the default export — gateway.ts plugin loop).
//
// Lifecycle integration: setup() starts the adapter (the polling loop is the
// Gateway lifecycle's responsibility; pollIntervalMs wires the timer);
// teardown() stops it. NO implicit activation: construction refuses without
// development_only_opt_in (developmentOnly:true), and the default export
// refuses to activate without an EXPLICIT options object — a declared
// contract confers NO privileges and validateAdapterLoad is a NECESSARY gate
// but NOT the only activation condition.
//
// DISCLOSURE: no real credentials exist in this environment; the adapter runs
// against the injectable transport seam (the tests use the controlled
// transport double — NOT real-platform validation; production_cutover:
// BLOCKED).
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.

import type { GatewayApi, OHarnessPlugin } from "@o-harness/core";
import { TelegramChannelAdapter, type TelegramAdapterOptions } from "./telegram-adapter.ts";

export {
  TelegramChannelAdapter,
  TelegramAdapterError,
  TelegramAdapterRefusalError,
  TelegramAdapterIsolationError,
  TelegramAdapterBackpressureError,
  TelegramAdapterStoreError,
  TelegramAdapterCorruptionError,
  mapTelegramChatType,
  TELEGRAM_ADAPTER_ID,
  TELEGRAM_DECLARED_CAPABILITIES,
} from "./telegram-adapter.ts";
export type {
  TelegramAdapterOptions,
  TelegramAdapterHealth,
  TelegramSendInput,
  RegisteredConversation,
} from "./telegram-adapter.ts";
export {
  ControlledTelegramTransport,
} from "./telegram-transport.ts";
export type {
  TelegramTransport,
  TelegramInboundMessage,
  TelegramSendAcceptance,
  TelegramChatRef,
} from "./telegram-transport.ts";
// ADDITIVE (E-W01 rework): the REAL Bot API transport over the global fetch
// (no new dependency). The frozen interface + the controlled double above
// are PRESERVED unchanged; this export is additive only.
export {
  TelegramHttpTransport,
  TelegramHttpTransportError,
  TELEGRAM_API_BASE,
} from "./telegram-http-transport.ts";
export type {
  TelegramHttpTransportOptions,
  TelegramHttpFetchFn,
  TelegramHttpFetchResponse,
} from "./telegram-http-transport.ts";

export interface TelegramPlugin {
  plugin: OHarnessPlugin;
  readonly adapter: TelegramChannelAdapter;
}

/** Construct the telegram plugin. The ADAPTER is constructed here (the
 *  frozen contract + the load gate run); the plugin wires it into the
 *  Gateway lifecycle. */
export function createTelegramPlugin(adapterOpts: TelegramAdapterOptions): TelegramPlugin {
  const adapter = new TelegramChannelAdapter(adapterOpts);
  const plugin: OHarnessPlugin = {
    name: "telegram-channel-adapter",
    setup(api: GatewayApi): void {
      // Explicit activation ONLY: the adapter constructor already refused
      // without development_only_opt_in. The health surface is exposed over
      // the EXISTING rpc router (no new channel surface).
      api.registerRpc("telegram.health", () => adapter.health());
      adapter.start();
    },
    teardown(): void {
      adapter.stop();
    },
  };
  return { plugin, adapter };
}

/** The default export for the gateway plugin loop (config.plugins). It
 *  REFUSES to activate without explicit construction — no implicit
 *  authority expansion, no implicit activation. */
const telegramPluginEntry: OHarnessPlugin = {
  name: "telegram-channel-adapter",
  setup(): void {
    throw new Error(
      "telegram plugin: explicit construction via createTelegramPlugin(opts) is REQUIRED (development_only_opt_in: developmentOnly:true) — the default entry NEVER activates implicitly (production_cutover: BLOCKED)",
    );
  },
};

export default telegramPluginEntry;