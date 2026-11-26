// WhatsApp Cloud API integration (P12): configuration, webhook verification/normalization, the
// Graph API outbound adapter and the worker's inbound handlers. Messages themselves belong to
// the messaging module; this module only adapts WhatsApp to it and to the P13 jobs.
export * from "./config";
export * from "./signature";
export * from "./status";
export {
  KIND_MESSAGE_RECEIVED as WHATSAPP_RECEIVED_KIND,
  KIND_MESSAGE_STATUS as WHATSAPP_STATUS_KIND,
  parseWebhook,
  type NormalizedInbound,
  type ParsedWebhook,
} from "./webhook";
export {
  MAX_WEBHOOK_BYTES,
  receiveVerification,
  receiveWebhook,
  type WebhookResponse,
} from "./receive";
export {
  buildGraphMessage,
  classifyGraphResponse,
  createWhatsAppAdapter,
  whatsappJobSchema,
  type FetchLike,
  type WhatsAppAdapterOptions,
  type WhatsAppJob,
} from "./adapter";
export { createWhatsAppInboundHandlers } from "./handler";
