// Messaging module public interface (ARCHITECTURE §6: getThread, saveDraft, sendAsUser;
// `ingest` is only proposed in SQL for provider adapters/P13 and is not exposed here).
//
// Every thread, message and draft is scoped to the actor's property. Guests and stays are
// read only through the reservation module's public guest service (GuestReadPort). Message
// bodies, sender labels and attachment metadata are untrusted guest content: they are
// returned as plain data for safe text rendering and are never instructions.
//
// A draft is never a message. sendAsUser is the explicit staff send boundary. Without a
// configured channel it records an audited attempt and returns provider_pending. For e-mail
// with a configured account (P11) it queues the message on the durable P13 outbox and returns
// `queued`; delivery is only ever confirmed later by the worker. Its result type has no
// success/delivered variant.
import { z } from "zod";
import type { Actor } from "@/contracts/access";
import type { LocalDate } from "@/contracts/dates";
import type { FailedResult, OperationResult } from "@/contracts/result";
import type { ReservationStatus } from "@/contracts/reservations";
import { authorize } from "@/modules/access";
import type { GuestProfile } from "@/modules/reservations";
import type { EmailDispatch, EmailMode } from "@/modules/email/config";
import type { WhatsAppDispatch } from "@/modules/whatsapp/config";
import { whatsappNotSentText } from "@/modules/whatsapp/status";
import type { Json } from "@/platform/supabase/database.types";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import { CHANNELS, DELIVERY_STATES, isChannel, unavailableMessage, type Channel } from "./channels";
import type { DeliveryState } from "./channels";
import { mapMessagingError } from "./errors";
import {
  createThreadSchema,
  draftActionSchema,
  invalid,
  linkThreadSchema,
  saveDraftSchema,
  sendActionSchema,
  type CreateThreadInput,
  type DraftActionInput,
  type LinkThreadInput,
  type SaveDraftInput,
  type SendActionInput,
} from "./validation";

export * from "./channels";
export * from "./validation";
export { mapMessagingError } from "./errors";

/** The reservation-module read P10 depends on (public guest service only). */
export interface GuestReadPort {
  getGuest(guestId: string): Promise<OperationResult<GuestProfile>>;
}

export interface LinkedStay {
  reservationId: string;
  code: string;
  status: ReservationStatus;
  arrival: LocalDate | null;
  departure: LocalDate | null;
}

/** Guest link as shown to staff; `unavailable` when the guest read failed (never guessed). */
export type GuestLink =
  | { state: "none" }
  | { state: "linked"; guestId: string; fullName: string; stays: LinkedStay[] }
  | { state: "unavailable"; guestId: string; message: string };

export interface ThreadSummary {
  id: string;
  channel: Channel;
  guestId: string | null;
  reservationId: string | null;
  externalConversationId: string | null;
  subject: string | null;
  revision: number;
  lastMessageAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InboxThread extends ThreadSummary {
  guest: GuestLink;
  stay: LinkedStay | null;
  hasDraft: boolean;
}

/** Count and page are one database snapshot; offsets may shift after new messages. */
export interface UnansweredPage {
  threads: InboxThread[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  /** Partial means guest decoration failed; count and thread selection remain exact. */
  completeness: "complete" | "partial";
}

export interface UnansweredOptions {
  limit?: number;
  offset?: number;
  channel?: Channel;
}

export interface AttachmentMeta {
  name: string;
  contentType: string | null;
  sizeBytes: number | null;
}

export interface ThreadMessage {
  id: string;
  direction: "inbound" | "outbound";
  /** Untrusted guest/provider text: render as plain text only. */
  body: string;
  senderDisplay: string | null;
  senderAddress: string | null;
  attachments: AttachmentMeta[];
  externalMessageId: string | null;
  deliveryState: DeliveryState;
  errorCode: string | null;
  errorDetail: string | null;
  providerOccurredAt: string | null;
  recordedAt: string;
}

export interface MessageDraft {
  id: string;
  threadId: string;
  body: string;
  revision: number;
  updatedAt: string;
}

export interface SendAttempt {
  id: number;
  draftId: string;
  draftRevision: number;
  /**
   * `queued`: handed to the durable outbox (P11 e-mail, P12 WhatsApp). Never a delivery claim.
   * `template_required` / `recipient_unknown`: explicit WhatsApp non-sends (P12).
   */
  outcome: "channel_unavailable" | "queued" | "template_required" | "recipient_unknown";
  messageId: string | null;
  attemptedAt: string;
}

export interface ThreadDetail extends InboxThread {
  messages: ThreadMessage[];
  draft: MessageDraft | null;
  sendAttempts: SendAttempt[];
}

export interface ThreadMutationResult {
  threadId: string;
  revision: number;
  replayed: boolean;
}

export interface DraftMutationResult {
  threadId: string;
  draftId: string;
  revision: number;
  replayed: boolean;
}

/**
 * Outcome of an explicit staff send. There is deliberately no "sent"/"delivered" variant:
 * either the channel is unavailable (draft kept) or the message was queued for the worker,
 * which alone records whether the provider accepted it.
 */
export type SendAsUserResult =
  | FailedResult
  | {
      status: "provider_pending";
      code: "channel_unavailable";
      message: string;
      channel: Channel;
      draftId: string;
      attemptId: number;
      replayed: boolean;
    }
  | {
      status: "queued";
      code: "message_queued";
      message: string;
      channel: Channel;
      mode: EmailMode;
      draftId: string;
      messageId: string;
      attemptId: number;
      replayed: boolean;
    }
  | {
      /** P12 WhatsApp: nothing was sent and the draft is kept; the reason is explicit. */
      status: "not_sent";
      code: "template_required" | "recipient_unknown";
      message: string;
      channel: Channel;
      draftId: string;
      attemptId: number;
      lastInboundAt: string | null;
      windowExpiresAt: string | null;
      replayed: boolean;
    };

export function queuedMessage(mode: EmailMode, channel: Channel = "email"): string {
  if (channel === "whatsapp") {
    return mode === "local"
      ? "Mensaje en cola para WhatsApp en modo local: solo llega a la API de prueba de este equipo. Se marcará «Enviado» cuando la API lo acepte."
      : mode === "sandbox"
        ? "Mensaje en cola para WhatsApp con el número de prueba de Meta. Se marcará «Enviado» cuando WhatsApp lo acepte."
        : "Mensaje en cola para WhatsApp. Se marcará «Enviado» cuando WhatsApp lo acepte.";
  }
  return mode === "local"
    ? "Mensaje en cola para envío por correo en modo local: llega solo al buzón de pruebas de este equipo. Se marcará «Enviado» cuando el servidor de correo lo acepte."
    : mode === "sandbox"
      ? "Mensaje en cola para envío por correo en el entorno de pruebas del proveedor. Se marcará «Enviado» cuando el servidor de correo lo acepte."
      : "Mensaje en cola para envío por correo. Se marcará «Enviado» cuando el servidor de correo lo acepte.";
}

const THREAD_COLUMNS =
  "id, channel, guest_id, reservation_id, external_conversation_id, subject, revision, last_message_at, created_at, updated_at";
const threadRow = z.object({
  id: z.string(),
  channel: z.enum(CHANNELS),
  guest_id: z.string().nullable(),
  reservation_id: z.string().nullable(),
  external_conversation_id: z.string().nullable(),
  subject: z.string().nullable(),
  revision: z.number(),
  last_message_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

const MESSAGE_COLUMNS =
  "id, direction, body, sender_display, sender_address, attachments, external_message_id, delivery_state, error_code, error_detail, provider_occurred_at, recorded_at";
const messageRow = z.object({
  id: z.string(),
  direction: z.enum(["inbound", "outbound"]),
  body: z.string(),
  sender_display: z.string().nullable(),
  sender_address: z.string().nullable(),
  attachments: z.unknown(),
  external_message_id: z.string().nullable(),
  delivery_state: z.enum(DELIVERY_STATES),
  error_code: z.string().nullable(),
  error_detail: z.string().nullable(),
  provider_occurred_at: z.string().nullable(),
  recorded_at: z.string(),
});

const draftRow = z.object({
  id: z.string(),
  thread_id: z.string(),
  body: z.string(),
  revision: z.number(),
  updated_at: z.string(),
});

const attemptRow = z.object({
  id: z.union([z.number(), z.string()]).transform(Number),
  draft_id: z.string(),
  draft_revision: z.number(),
  outcome: z.enum(["channel_unavailable", "queued", "template_required", "recipient_unknown"]),
  message_id: z.string().nullable(),
  attempted_at: z.string(),
});

function toThread(row: z.infer<typeof threadRow>): ThreadSummary {
  return {
    id: row.id,
    channel: row.channel,
    guestId: row.guest_id,
    reservationId: row.reservation_id,
    externalConversationId: row.external_conversation_id,
    subject: row.subject,
    revision: row.revision,
    lastMessageAt: row.last_message_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Provider attachment metadata is untrusted: keep only bounded, typed display fields. */
export function parseAttachments(value: unknown): AttachmentMeta[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 20).flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    const name = typeof record.name === "string" ? record.name.trim().slice(0, 200) : "";
    return [
      {
        name: name || "Adjunto sin nombre",
        contentType:
          typeof record.content_type === "string" ? record.content_type.slice(0, 100) : null,
        sizeBytes:
          typeof record.size_bytes === "number" && Number.isFinite(record.size_bytes)
            ? record.size_bytes
            : null,
      },
    ];
  });
}

export function toMessage(row: z.infer<typeof messageRow>): ThreadMessage {
  return {
    id: row.id,
    direction: row.direction,
    body: row.body,
    senderDisplay: row.sender_display,
    senderAddress: row.sender_address,
    attachments: parseAttachments(row.attachments),
    externalMessageId: row.external_message_id,
    deliveryState: row.delivery_state,
    errorCode: row.error_code,
    errorDetail: row.error_detail,
    providerOccurredAt: row.provider_occurred_at,
    recordedAt: row.recorded_at,
  };
}

function unexpected(): FailedResult {
  const correlationId = crypto.randomUUID();
  console.error("[messaging] unexpected response", { correlationId });
  return {
    status: "retryable_failure",
    code: "unexpected_response",
    message: `Respuesta inesperada del servidor. Intente de nuevo (referencia ${correlationId.slice(0, 8)}).`,
    correlationId,
  };
}

const VIEW_DENIED: FailedResult = {
  status: "denied",
  code: "permission_denied",
  message: "Su rol no tiene acceso a los mensajes de este hotel.",
};
const SEND_DENIED: FailedResult = {
  status: "denied",
  code: "permission_denied",
  message: "Su rol no puede redactar ni enviar mensajes en este hotel.",
};
const THREAD_NOT_FOUND: FailedResult = {
  status: "not_found",
  code: "thread_not_found",
  message: "La conversación no existe.",
};

export function createMessagingService(
  client: AppSupabaseClient,
  actor: Actor,
  deps: {
    guests: GuestReadPort;
    /** Server-side e-mail transport configuration; null/absent = e-mail unavailable. */
    emailDispatch?: EmailDispatch | null;
    /** P12: present only when the server's WhatsApp sender is configured. */
    whatsappDispatch?: WhatsAppDispatch | null;
  },
) {
  const db = client;
  const propertyId = actor.property.id;

  /** Resolves guest links once per guest; a failed read is shown as unavailable. */
  async function resolveGuests(ids: string[]): Promise<Map<string, GuestLink>> {
    const unique = [...new Set(ids)];
    const results = await Promise.all(
      unique.map(async (id) => {
        try {
          return await deps.guests.getGuest(id);
        } catch {
          return unexpected();
        }
      }),
    );
    return new Map(
      unique.map((id, i): [string, GuestLink] => {
        const result = results[i]!;
        if (result.status !== "ok") {
          return [
            id,
            {
              state: "unavailable",
              guestId: id,
              message: "No se pudo leer el huésped vinculado.",
            },
          ];
        }
        return [
          id,
          {
            state: "linked",
            guestId: id,
            fullName: result.data.fullName,
            stays: result.data.stays.map((s) => ({
              reservationId: s.reservationId,
              code: s.code,
              status: s.status,
              arrival: s.arrival,
              departure: s.departure,
            })),
          },
        ];
      }),
    );
  }

  function decorate(thread: ThreadSummary, guests: Map<string, GuestLink>, hasDraft: boolean) {
    const guest: GuestLink = thread.guestId
      ? (guests.get(thread.guestId) ?? { state: "none" })
      : { state: "none" };
    const stay =
      guest.state === "linked" && thread.reservationId
        ? (guest.stays.find((s) => s.reservationId === thread.reservationId) ?? null)
        : null;
    return { ...thread, guest, stay, hasDraft };
  }

  async function listThreads(
    filter: { channel?: Channel; guestId?: string } = {},
  ): Promise<OperationResult<InboxThread[]>> {
    if (!authorize(actor, "messages.view")) return VIEW_DENIED;
    let query = db.from("message_threads").select(THREAD_COLUMNS).eq("property_id", propertyId);
    if (filter.channel && isChannel(filter.channel)) query = query.eq("channel", filter.channel);
    if (filter.guestId && z.uuid().safeParse(filter.guestId).success) {
      query = query.eq("guest_id", filter.guestId);
    }
    const { data, error } = await query
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) return mapMessagingError(error);
    const rows = z.array(threadRow).safeParse(data);
    if (!rows.success) return unexpected();
    const threads = rows.data.map(toThread);
    const ids = threads.map((t) => t.id);
    const drafts = ids.length
      ? await db
          .from("message_drafts")
          .select("thread_id")
          .eq("property_id", propertyId)
          .eq("status", "active")
          .in("thread_id", ids)
      : { data: [], error: null };
    if (drafts.error) return mapMessagingError(drafts.error);
    const draftRows = z.array(z.object({ thread_id: z.string() })).safeParse(drafts.data);
    if (!draftRows.success) return unexpected();
    const withDraft = new Set(draftRows.data.map((d) => d.thread_id));
    const guests = await resolveGuests(threads.flatMap((t) => (t.guestId ? [t.guestId] : [])));
    return { status: "ok", data: threads.map((t) => decorate(t, guests, withDraft.has(t.id))) };
  }

  /** SQL selects latest inbound BEFORE paging; no message bodies/history are fetched. */
  async function listThreadsAwaitingReplyPage(
    options: UnansweredOptions = {},
  ): Promise<OperationResult<UnansweredPage>> {
    if (!authorize(actor, "messages.view")) return VIEW_DENIED;
    const parsed = z
      .object({
        limit: z.number().int().min(1).max(100).default(50),
        offset: z.number().int().min(0).max(2147483647).default(0),
        channel: z.enum(CHANNELS).optional(),
      })
      .safeParse(options);
    if (!parsed.success)
      return {
        status: "validation",
        code: "invalid_page",
        message: "Seleccione un límite entre 1 y 100 y una posición válida.",
      };
    const { limit, offset, channel } = parsed.data;
    try {
      const { data, error } = await db.rpc("read_unanswered_threads", {
        p_property_id: propertyId,
        p_limit: limit,
        p_offset: offset,
        p_channel: channel,
      });
      if (error) return mapMessagingError(error);
      const page = z
        .object({
          total: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
          threads: z.array(threadRow.extend({ has_draft: z.boolean() })).max(limit),
        })
        .safeParse(data);
      if (
        !page.success ||
        page.data.threads.length !== Math.min(limit, Math.max(0, page.data.total - offset))
      ) {
        return unexpected();
      }
      const guests = await resolveGuests(
        page.data.threads.flatMap((t) => (t.guest_id ? [t.guest_id] : [])),
      );
      const threads = page.data.threads.map((t) => decorate(toThread(t), guests, t.has_draft));
      return {
        status: "ok",
        data: {
          threads,
          total: page.data.total,
          limit,
          offset,
          hasMore: offset + threads.length < page.data.total,
          completeness: threads.some((t) => t.guest.state === "unavailable")
            ? "partial"
            : "complete",
        },
      };
    } catch {
      return unexpected();
    }
  }

  /** Compatible first-page array API. Use Page for accurate totals and pagination. */
  async function listThreadsAwaitingReply(): Promise<OperationResult<InboxThread[]>> {
    const result = await listThreadsAwaitingReplyPage({ limit: 100 });
    if (result.status !== "ok") return result;
    return { status: "ok", data: result.data.threads };
  }

  async function getThread(threadId: string): Promise<OperationResult<ThreadDetail>> {
    if (!authorize(actor, "messages.view")) return VIEW_DENIED;
    if (!z.uuid().safeParse(threadId).success) return THREAD_NOT_FOUND;
    const [thread, messages, drafts, attempts] = await Promise.all([
      db
        .from("message_threads")
        .select(THREAD_COLUMNS)
        .eq("id", threadId)
        .eq("property_id", propertyId)
        .maybeSingle(),
      db
        .from("messages")
        .select(MESSAGE_COLUMNS)
        .eq("thread_id", threadId)
        .eq("property_id", propertyId)
        .order("recorded_at")
        .limit(500),
      db
        .from("message_drafts")
        .select("id, thread_id, body, revision, updated_at")
        .eq("thread_id", threadId)
        .eq("property_id", propertyId)
        .eq("status", "active")
        .limit(1),
      db
        .from("message_send_attempts")
        .select("id, draft_id, draft_revision, outcome, message_id, attempted_at")
        .eq("thread_id", threadId)
        .eq("property_id", propertyId)
        .order("attempted_at", { ascending: false })
        .limit(20),
    ]);
    for (const r of [thread, messages, drafts, attempts]) {
      if (r.error) return mapMessagingError(r.error);
    }
    if (!thread.data) return THREAD_NOT_FOUND;
    const t = threadRow.safeParse(thread.data);
    const m = z.array(messageRow).safeParse(messages.data);
    const d = z.array(draftRow).safeParse(drafts.data);
    const a = z.array(attemptRow).safeParse(attempts.data);
    if (!t.success || !m.success || !d.success || !a.success) return unexpected();
    const summary = toThread(t.data);
    const guests = await resolveGuests(summary.guestId ? [summary.guestId] : []);
    const draft = d.data[0];
    const ordered = m.data
      .map(toMessage)
      .sort((x, y) =>
        (x.providerOccurredAt ?? x.recordedAt) < (y.providerOccurredAt ?? y.recordedAt) ? -1 : 1,
      );
    return {
      status: "ok",
      data: {
        ...decorate(summary, guests, Boolean(draft)),
        messages: ordered,
        draft: draft
          ? {
              id: draft.id,
              threadId: draft.thread_id,
              body: draft.body,
              revision: draft.revision,
              updatedAt: draft.updated_at,
            }
          : null,
        sendAttempts: a.data.map((x) => ({
          id: x.id,
          draftId: x.draft_id,
          draftRevision: x.draft_revision,
          outcome: x.outcome,
          messageId: x.message_id,
          attemptedAt: x.attempted_at,
        })),
      },
    };
  }

  async function mutate(
    action: "create_thread" | "link_thread" | "save_draft" | "discard_draft" | "request_send",
    key: string,
    payload: Json,
  ): Promise<OperationResult<Record<string, unknown>>> {
    const { data, error } = await db.rpc("messaging_mutate", {
      p_property_id: propertyId,
      p_action: action,
      p_idempotency_key: key,
      p_payload: payload,
    });
    if (error) return mapMessagingError(error);
    if (!data || typeof data !== "object") return unexpected();
    return { status: "ok", data: data as Record<string, unknown> };
  }

  const threadResult = z.object({
    thread_id: z.string(),
    revision: z.number(),
    replayed: z.boolean(),
  });
  const draftResult = threadResult.extend({ draft_id: z.string() });

  async function createThread(
    input: CreateThreadInput,
  ): Promise<OperationResult<ThreadMutationResult>> {
    if (!authorize(actor, "messages.send")) return SEND_DENIED;
    const parsed = createThreadSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    const result = await mutate("create_thread", v.idempotencyKey, {
      channel: v.channel,
      guest_id: v.guestId,
      reservation_id: v.reservationId ?? null,
      subject: v.subject ?? null,
    });
    if (result.status !== "ok") return result;
    const r = threadResult.safeParse(result.data);
    if (!r.success) return unexpected();
    return {
      status: "ok",
      data: { threadId: r.data.thread_id, revision: r.data.revision, replayed: r.data.replayed },
    };
  }

  async function linkThread(
    input: LinkThreadInput,
  ): Promise<OperationResult<ThreadMutationResult>> {
    if (!authorize(actor, "messages.send")) return SEND_DENIED;
    const parsed = linkThreadSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    const result = await mutate("link_thread", v.idempotencyKey, {
      thread_id: v.threadId,
      expected_revision: v.expectedRevision,
      guest_id: v.guestId ?? null,
      reservation_id: v.reservationId ?? null,
    });
    if (result.status !== "ok") return result;
    const r = threadResult.safeParse(result.data);
    if (!r.success) return unexpected();
    return {
      status: "ok",
      data: { threadId: r.data.thread_id, revision: r.data.revision, replayed: r.data.replayed },
    };
  }

  /** Creates the thread's draft (no draftId) or edits it at expectedRevision. Never sends. */
  async function saveDraft(input: SaveDraftInput): Promise<OperationResult<DraftMutationResult>> {
    if (!authorize(actor, "messages.send")) return SEND_DENIED;
    const parsed = saveDraftSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    const result = await mutate("save_draft", v.idempotencyKey, {
      thread_id: v.threadId,
      body: v.body,
      ...(v.draftId ? { draft_id: v.draftId, expected_revision: v.expectedRevision } : {}),
    });
    if (result.status !== "ok") return result;
    const r = draftResult.safeParse(result.data);
    if (!r.success) return unexpected();
    return {
      status: "ok",
      data: {
        threadId: r.data.thread_id,
        draftId: r.data.draft_id,
        revision: r.data.revision,
        replayed: r.data.replayed,
      },
    };
  }

  async function discardDraft(
    input: DraftActionInput,
  ): Promise<OperationResult<DraftMutationResult>> {
    if (!authorize(actor, "messages.send")) return SEND_DENIED;
    const parsed = draftActionSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    const result = await mutate("discard_draft", v.idempotencyKey, {
      draft_id: v.draftId,
      expected_revision: v.expectedRevision,
    });
    if (result.status !== "ok") return result;
    const r = draftResult.safeParse(result.data);
    if (!r.success) return unexpected();
    return {
      status: "ok",
      data: {
        threadId: r.data.thread_id,
        draftId: r.data.draft_id,
        revision: r.data.revision,
        replayed: r.data.replayed,
      },
    };
  }

  /** Channel of a draft's thread (RLS-scoped read), to route the send to its boundary. */
  async function draftChannel(draftId: string): Promise<OperationResult<Channel>> {
    const { data, error } = await db
      .from("message_drafts")
      .select("thread_id")
      .eq("id", draftId)
      .eq("property_id", propertyId)
      .maybeSingle();
    if (error) return mapMessagingError(error);
    if (!data)
      return { status: "not_found", code: "draft_not_found", message: "El borrador no existe." };
    const thread = await db
      .from("message_threads")
      .select("channel")
      .eq("id", data.thread_id)
      .eq("property_id", propertyId)
      .maybeSingle();
    if (thread.error) return mapMessagingError(thread.error);
    if (!thread.data || !isChannel(thread.data.channel)) return THREAD_NOT_FOUND;
    return { status: "ok", data: thread.data.channel };
  }

  /**
   * P12 WhatsApp send boundary (public.messaging_send_whatsapp). Queues only with a configured
   * sender, an enabled property account, a known recipient and either an open 24-hour window
   * (free text) or an approved template; otherwise an explicit, audited non-send.
   */
  async function sendWhatsApp(v: z.output<typeof sendActionSchema>): Promise<SendAsUserResult> {
    const dispatch = deps.whatsappDispatch
      ? { account_ref: deps.whatsappDispatch.accountRef, mode: deps.whatsappDispatch.mode }
      : null;
    const { data, error } = await db.rpc("messaging_send_whatsapp", {
      p_property_id: propertyId,
      p_idempotency_key: v.idempotencyKey,
      p_payload: {
        draft_id: v.draftId,
        expected_revision: v.expectedRevision,
        ...(dispatch ? { dispatch } : {}),
        ...(v.template
          ? { template: { template_id: v.template.templateId, params: v.template.params } }
          : {}),
      },
    });
    if (error) return mapMessagingError(error);
    const r = z
      .object({
        outcome: z.enum([
          "queued",
          "channel_unavailable",
          "template_required",
          "recipient_unknown",
        ]),
        draft_id: z.string(),
        attempt_id: z.union([z.number(), z.string()]).transform(Number),
        message_id: z.string().optional(),
        mode: z.enum(["local", "sandbox", "live"]).optional(),
        last_inbound_at: z.string().optional(),
        window_expires_at: z.string().optional(),
        replayed: z.boolean(),
      })
      .safeParse(data);
    if (!r.success) return unexpected();
    const d = r.data;
    if (d.outcome === "queued" && d.message_id && d.mode) {
      return {
        status: "queued",
        code: "message_queued",
        message: queuedMessage(d.mode, "whatsapp"),
        channel: "whatsapp",
        mode: d.mode,
        draftId: d.draft_id,
        messageId: d.message_id,
        attemptId: d.attempt_id,
        replayed: d.replayed,
      };
    }
    if (d.outcome === "template_required" || d.outcome === "recipient_unknown") {
      return {
        status: "not_sent",
        code: d.outcome,
        message: whatsappNotSentText(d.outcome, d.window_expires_at ?? null),
        channel: "whatsapp",
        draftId: d.draft_id,
        attemptId: d.attempt_id,
        lastInboundAt: d.last_inbound_at ?? null,
        windowExpiresAt: d.window_expires_at ?? null,
        replayed: d.replayed,
      };
    }
    if (d.outcome !== "channel_unavailable") return unexpected();
    return {
      status: "provider_pending",
      code: "channel_unavailable",
      message: unavailableMessage("whatsapp"),
      channel: "whatsapp",
      draftId: d.draft_id,
      attemptId: d.attempt_id,
      replayed: d.replayed,
    };
  }

  /**
   * Explicit staff send of the current draft revision. The database records an audited
   * attempt. Without a configured channel the outcome is channel_unavailable (no message, the
   * draft stays editable). For e-mail with a configured account the message is queued on the
   * durable outbox in the same transaction and the draft is marked sent.
   */
  async function sendAsUser(input: SendActionInput): Promise<SendAsUserResult> {
    if (!authorize(actor, "messages.send")) return SEND_DENIED;
    const parsed = sendActionSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    // WhatsApp has its own send boundary (window/template rules). Without a configured
    // WhatsApp sender a WhatsApp draft takes the common path: an honest channel_unavailable.
    if (deps.whatsappDispatch || v.template) {
      const channel = await draftChannel(v.draftId);
      if (channel.status !== "ok") return channel;
      if (channel.data === "whatsapp") return sendWhatsApp(v);
    }
    if (v.template) {
      return {
        status: "validation",
        code: "template_not_supported",
        message: "Las plantillas solo aplican a WhatsApp.",
        field: "template",
      };
    }
    const dispatch = deps.emailDispatch
      ? { account_ref: deps.emailDispatch.accountRef, mode: deps.emailDispatch.mode }
      : null;
    const result = await mutate("request_send", v.idempotencyKey, {
      draft_id: v.draftId,
      expected_revision: v.expectedRevision,
      ...(dispatch ? { dispatch } : {}),
    });
    if (result.status !== "ok") return result;
    const queued = z
      .object({
        outcome: z.literal("queued"),
        channel: z.enum(CHANNELS),
        mode: z.enum(["local", "sandbox", "live"]),
        draft_id: z.string(),
        message_id: z.string(),
        attempt_id: z.union([z.number(), z.string()]).transform(Number),
        replayed: z.boolean(),
      })
      .safeParse(result.data);
    if (queued.success) {
      return {
        status: "queued",
        code: "message_queued",
        message: queuedMessage(queued.data.mode, queued.data.channel),
        channel: queued.data.channel,
        mode: queued.data.mode,
        draftId: queued.data.draft_id,
        messageId: queued.data.message_id,
        attemptId: queued.data.attempt_id,
        replayed: queued.data.replayed,
      };
    }
    const r = z
      .object({
        outcome: z.literal("channel_unavailable"),
        channel: z.enum(CHANNELS),
        draft_id: z.string(),
        attempt_id: z.union([z.number(), z.string()]).transform(Number),
        replayed: z.boolean(),
      })
      .safeParse(result.data);
    if (!r.success) return unexpected();
    return {
      status: "provider_pending",
      code: "channel_unavailable",
      message: unavailableMessage(r.data.channel),
      channel: r.data.channel,
      draftId: r.data.draft_id,
      attemptId: r.data.attempt_id,
      replayed: r.data.replayed,
    };
  }

  return {
    listThreads,
    listThreadsAwaitingReply,
    listThreadsAwaitingReplyPage,
    getThread,
    createThread,
    linkThread,
    saveDraft,
    discardDraft,
    sendAsUser,
  };
}

export type MessagingService = ReturnType<typeof createMessagingService>;
