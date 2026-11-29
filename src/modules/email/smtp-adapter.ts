// SMTP outbound adapter for the P13 worker (P11). Provider-neutral: works with any SMTP
// submission endpoint; in local mode that is the local mail catcher.
//
// Capability flags are honest: SMTP has no idempotency key, so a repeat after an unknown
// outcome could deliver twice. `idempotentDelivery` is therefore false and messages are
// queued as `reconcile_first`; the P13 recovery guard sends an unknown outcome to
// reconciliation instead of resending it.
import nodemailer from "nodemailer";
import { z } from "zod";
import type { DispatchedJob, HandlerOutcome, OutboundAdapter } from "@/modules/channels";
import {
  EMAIL_PROVIDER,
  EMAIL_SEND_KIND,
  emailSenderAllowed,
  type EmailMode,
  type SmtpSettings,
} from "./config";

const messageIdSchema = z.string().regex(/^<[^<>\s]{1,296}@[^<>\s]{1,296}>$/);

/** The normalized job payload written by request_send (see the P11 migration). */
export const emailJobSchema = z.object({
  message_id: z.uuid(),
  thread_id: z.uuid().optional(),
  mode: z.enum(["local", "sandbox", "live"]),
  from: z.object({ address: z.email(), name: z.string().max(200).nullable() }),
  to: z.email(),
  subject: z.string().min(1).max(200),
  text: z.string().min(1).max(20_000),
  message_id_header: messageIdSchema,
  in_reply_to: messageIdSchema.nullable(),
  references: z.array(messageIdSchema).max(50),
});
export type EmailJob = z.infer<typeof emailJobSchema>;

export interface MailEnvelope {
  from: { name: string; address: string };
  to: string;
  subject: string;
  text: string;
  messageId: string;
  inReplyTo?: string;
  references?: string[];
  headers: Record<string, string>;
  /** Defence in depth: nodemailer must never read files or fetch URLs for this message. */
  disableFileAccess: true;
  disableUrlAccess: true;
}

/** Minimal transport surface (nodemailer's Transporter satisfies it). */
export interface MailTransport {
  sendMail(mail: MailEnvelope): Promise<{
    messageId?: string;
    accepted?: unknown[];
    rejected?: unknown[];
  }>;
}

/** Builds the RFC 5322 message, including threading headers. Pure; used by tests. */
export function buildMail(job: EmailJob): MailEnvelope {
  return {
    from: { name: job.from.name ?? "", address: job.from.address },
    to: job.to,
    subject: job.subject,
    text: job.text,
    messageId: job.message_id_header,
    ...(job.in_reply_to ? { inReplyTo: job.in_reply_to } : {}),
    ...(job.references.length ? { references: job.references } : {}),
    headers: {
      // Correlates catcher/provider records with the PosadaOS message without guest data.
      "X-PosadaOS-Message": job.message_id,
    },
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

interface SmtpErrorShape {
  code?: unknown;
  responseCode?: unknown;
  command?: unknown;
}

/**
 * Maps an SMTP/transport failure to a P13 outcome. Only stable codes are kept; provider
 * text never leaves this function.
 * - Connection/DNS/greeting failures before any envelope command: nothing was sent → retryable.
 * - 4xx replies: temporary → retryable.
 * - 5xx replies and authentication failures: rejected → terminal.
 * - Anything after the message data started (or unclassifiable): outcome unknown.
 */
export function classifySmtpError(error: unknown): HandlerOutcome {
  const e = (error ?? {}) as SmtpErrorShape;
  const code = typeof e.code === "string" ? e.code : "";
  const response = typeof e.responseCode === "number" ? e.responseCode : null;
  const command = typeof e.command === "string" ? e.command.toUpperCase() : "";
  const dataPhase = command === "DATA" || command === "DATA_END" || command.startsWith("BDAT");

  if (code === "GMAIL_FROM_MISMATCH") return { kind: "terminal", code: "gmail_from_mismatch" };
  if (code === "EAUTH") return { kind: "terminal", code: "smtp_auth_failed" };
  if (response !== null && response >= 500) {
    if (dataPhase) return { kind: "terminal", code: "smtp_message_rejected" };
    return {
      kind: "terminal",
      code: command.startsWith("RCPT") ? "smtp_recipient_rejected" : "smtp_rejected",
    };
  }
  if (response !== null && response >= 400) {
    return { kind: "retryable", code: "smtp_temporary_failure" };
  }
  if (!dataPhase && (code === "ECONNECTION" || code === "EDNS" || command === "CONN")) {
    return { kind: "retryable", code: "smtp_unreachable" };
  }
  if (code === "EENVELOPE" || code === "EMESSAGE") {
    return { kind: "terminal", code: "email_message_invalid" };
  }
  return { kind: "unknown", code: "smtp_outcome_unknown" };
}

export function createSmtpTransport(smtp: SmtpSettings): MailTransport {
  const transport = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    requireTLS: smtp.requireTls,
    auth: smtp.auth ?? undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    disableFileAccess: true,
    disableUrlAccess: true,
  }) as unknown as MailTransport;
  return {
    async sendMail(mail) {
      if (!emailSenderAllowed(smtp, mail.from.address)) {
        throw Object.assign(new Error("Gmail sender mismatch"), { code: "GMAIL_FROM_MISMATCH" });
      }
      return transport.sendMail(mail);
    },
  };
}

export interface EmailAdapterOptions {
  mode: EmailMode;
  transport: MailTransport;
}

export function createEmailAdapter(options: EmailAdapterOptions): OutboundAdapter {
  return {
    provider: EMAIL_PROVIDER,
    capabilities: { outboundKinds: new Set([EMAIL_SEND_KIND]), idempotentDelivery: false },
    async deliver(job: DispatchedJob): Promise<HandlerOutcome> {
      if (job.kind !== EMAIL_SEND_KIND) {
        return { kind: "provider_unavailable", code: "capability_unsupported" };
      }
      const parsed = emailJobSchema.safeParse(job.normalized);
      if (!parsed.success) return { kind: "terminal", code: "email_payload_invalid" };
      // A job queued for another mode (e.g. local test) is never delivered by this transport.
      if (parsed.data.mode !== options.mode) {
        return { kind: "provider_unavailable", code: "provider_unconfigured" };
      }
      let info: Awaited<ReturnType<MailTransport["sendMail"]>>;
      try {
        info = await options.transport.sendMail(buildMail(parsed.data));
      } catch (error) {
        return classifySmtpError(error);
      }
      if (Array.isArray(info.rejected) && info.rejected.length > 0) {
        return { kind: "terminal", code: "smtp_recipient_rejected" };
      }
      return { kind: "succeeded", externalRef: parsed.data.message_id_header };
    },
  };
}
