// E-mail channel integration (P11): configuration, the SMTP outbound adapter, the signed
// provider-neutral inbound contract and the worker's inbound handler. Messages themselves
// belong to the messaging module; this module only adapts e-mail to it and to the P13 jobs.
export * from "./config";
export * from "./html";
export * from "./inbound";
export * from "./status";
export { receiveInboundEmail, type InboundResponse } from "./receive";
export {
  buildMail,
  classifySmtpError,
  createEmailAdapter,
  createSmtpTransport,
  emailJobSchema,
  type EmailAdapterOptions,
  type EmailJob,
  type MailEnvelope,
  type MailTransport,
} from "./smtp-adapter";
export { createEmailInboundHandler } from "./handler";
