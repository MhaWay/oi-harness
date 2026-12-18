// SPEC-E001 / CONTRACT-FREEZE-E001 — Tranche E (Multichannel Integration) —
// E001_WHATSAPP_OFFICIAL_VERTICAL: WHATSAPP PLUGIN ENTRY — the frozen plugin
// shape (OHarnessPlugin, @o-harness/core: { name, setup(api), teardown? };
// the gateway loads plugins from config.plugins through the default export —
// gateway.ts plugin loop).
//
// Lifecycle integration: setup() starts the adapter; teardown() stops it.
// NO implicit activation: construction refuses without
// development_only_opt_in (developmentOnly:true), and the default export
// refuses to activate without an EXPLICIT options object — a declared
// contract confers NO privileges and validateAdapterLoad is a NECESSARY gate
// but NOT the only activation condition.
//
// DISCLOSURE: no real credentials exist in this environment; the adapter
// runs against the injectable transport seam (the tests use the controlled
// transport double — NOT real-platform validation; the external prerequisites
// are DECLARED, never simulated; production_cutover: BLOCKED).
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.

import type { GatewayApi, OHarnessPlugin } from "@o-harness/core";
import { WhatsAppChannelAdapter, type WhatsAppAdapterOptions } from "./whatsapp-adapter.ts";

export {
  WhatsAppChannelAdapter,
  WhatsAppAdapterError,
  WhatsAppAdapterRefusalError,
  WhatsAppAdapterIsolationError,
  WhatsAppAdapterBackpressureError,
  WhatsAppAdapterStoreError,
  WhatsAppAdapterCorruptionError,
  mapWhatsAppConversationType,
  WHATSAPP_ADAPTER_ID,
  WHATSAPP_CUSTOMER_SERVICE_WINDOW_MS,
  WHATSAPP_DECLARED_CAPABILITIES,
  WHATSAPP_EXTERNAL_PREREQUISITES,
} from "./whatsapp-adapter.ts";
export type {
  WhatsAppAdapterOptions,
  WhatsAppAdapterHealth,
  WhatsAppSendInput,
  RegisteredConversation,
  WhatsAppWebhookResult,
} from "./whatsapp-adapter.ts";
export {
  ControlledWhatsAppTransport,
  parseWhatsAppWebhookPayload,
  WhatsAppWebhookError,
} from "./whatsapp-transport.ts";
export type {
  WhatsAppTransport,
  WhatsAppInboundMessage,
  WhatsAppSendAcceptance,
  WhatsAppChatRef,
  WhatsAppTemplateMessage,
  WhatsAppTemplateComponent,
} from "./whatsapp-transport.ts";

export interface WhatsAppPlugin {
  plugin: OHarnessPlugin;
  readonly adapter: WhatsAppChannelAdapter;
}

/** Construct the whatsapp plugin. The ADAPTER is constructed here (the
 *  frozen contract + the load gate run); the plugin wires it into the
 *  Gateway lifecycle. */
export function createWhatsAppPlugin(adapterOpts: WhatsAppAdapterOptions): WhatsAppPlugin {
  const adapter = new WhatsAppChannelAdapter(adapterOpts);
  const plugin: OHarnessPlugin = {
    name: "whatsapp-channel-adapter",
    setup(api: GatewayApi): void {
      // Explicit activation ONLY: the adapter constructor already refused
      // without development_only_opt_in. The health surface is exposed over
      // the EXISTING rpc router (no new channel surface).
      api.registerRpc("whatsapp.health", () => adapter.health());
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
const whatsappPluginEntry: OHarnessPlugin = {
  name: "whatsapp-channel-adapter",
  setup(): void {
    throw new Error(
      "whatsapp plugin: explicit construction via createWhatsAppPlugin(opts) is REQUIRED (development_only_opt_in: developmentOnly:true) — the default entry NEVER activates implicitly (production_cutover: BLOCKED)",
    );
  },
};

export default whatsappPluginEntry;
