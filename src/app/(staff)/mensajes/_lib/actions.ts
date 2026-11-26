"use server";

import type { Route } from "next";
import { redirect } from "next/navigation";
import { authorize } from "@/modules/access";
import { isChannel } from "@/modules/messaging";
import { isOtaProvider, readOtaRuntime, sendOtaDraft } from "@/modules/channels/ota";
import { createUserClient } from "@/platform/supabase/server";
import { messagingFailure, type MessagingFormState } from "./form-state";
import { requireMessagingStaff } from "./services";

const values = (formData: FormData) =>
  Object.fromEntries([...formData.entries()].map(([k, v]) => [k, String(v)])) as Record<
    string,
    string
  >;

async function sender(v: Record<string, string>) {
  const ctx = await requireMessagingStaff();
  if (!authorize(ctx.actor, "messages.send")) {
    return {
      denied: {
        status: "error",
        title: "Acción no permitida",
        message: "Su rol no puede redactar ni enviar mensajes en este hotel.",
        code: "permission_denied",
        idempotencyKey: v.idempotencyKey,
        values: v,
      } satisfies MessagingFormState,
    };
  }
  return { ctx };
}

const threadUrl = (threadId: string, resultado: string) =>
  `/mensajes/${threadId}?resultado=${resultado}` as Route;

export async function createThreadAction(
  _prev: MessagingFormState,
  formData: FormData,
): Promise<MessagingFormState> {
  const v = values(formData);
  const { ctx, denied } = await sender(v);
  if (!ctx) return denied;
  const result = await ctx.messaging.createThread({
    idempotencyKey: v.idempotencyKey ?? "",
    channel: (isChannel(v.channel) ? v.channel : "") as "email",
    guestId: v.guestId ?? "",
    reservationId: v.reservationId,
    subject: v.subject,
  });
  if (result.status !== "ok") return messagingFailure(result, v);
  redirect(threadUrl(result.data.threadId, result.data.replayed ? "repetida" : "creada"));
}

export async function linkThreadAction(
  _prev: MessagingFormState,
  formData: FormData,
): Promise<MessagingFormState> {
  const v = values(formData);
  const { ctx, denied } = await sender(v);
  if (!ctx) return denied;
  const result = await ctx.messaging.linkThread({
    idempotencyKey: v.idempotencyKey ?? "",
    threadId: v.threadId ?? "",
    expectedRevision: Number(v.expectedRevision),
    guestId: v.guestId,
    reservationId: v.reservationId,
  });
  if (result.status !== "ok") return messagingFailure(result, v);
  redirect(threadUrl(result.data.threadId, result.data.replayed ? "repetida" : "vinculada"));
}

export async function saveDraftAction(
  _prev: MessagingFormState,
  formData: FormData,
): Promise<MessagingFormState> {
  const v = values(formData);
  const { ctx, denied } = await sender(v);
  if (!ctx) return denied;
  const result = await ctx.messaging.saveDraft({
    idempotencyKey: v.idempotencyKey ?? "",
    threadId: v.threadId ?? "",
    body: v.body ?? "",
    draftId: v.draftId,
    expectedRevision: v.draftId ? Number(v.expectedRevision) : undefined,
  });
  if (result.status !== "ok") return messagingFailure(result, v);
  redirect(threadUrl(result.data.threadId, result.data.replayed ? "repetida" : "borrador"));
}

/**
 * Draft controls: "discard" or an explicit "send". A send never claims delivery: without a
 * configured channel the module returns provider_pending; with configured e-mail it returns
 * queued, and only the worker later marks the message as sent.
 */
export async function draftAction(
  _prev: MessagingFormState,
  formData: FormData,
): Promise<MessagingFormState> {
  const v = values(formData);
  const { ctx, denied } = await sender(v);
  if (!ctx) return denied;
  const input = {
    idempotencyKey: v.idempotencyKey ?? "",
    draftId: v.draftId ?? "",
    expectedRevision: Number(v.expectedRevision),
  };
  if (v.intent === "discard") {
    const result = await ctx.messaging.discardDraft(input);
    if (result.status !== "ok") return messagingFailure(result, v);
    redirect(threadUrl(result.data.threadId, "descartado"));
  }
  // P14/P15: a Booking.com/Expedia thread goes through the OTA send only when that provider's
  // runtime is configured (local simulator); otherwise the messaging send records the honest
  // channel_unavailable attempt and the page shows the needs-access state.
  const thread = await ctx.messaging.getThread(v.threadId ?? "");
  if (
    thread.status === "ok" &&
    isOtaProvider(thread.data.channel) &&
    readOtaRuntime(thread.data.channel).state === "configured"
  ) {
    const sent = await sendOtaDraft(await createUserClient(), ctx.actor.property.id, input);
    if (sent.status === "queued") {
      redirect(threadUrl(thread.data.id, sent.replayed ? "repetida" : "envio-en-cola"));
    }
    if (sent.status === "provider_pending") {
      redirect(threadUrl(thread.data.id, "envio-no-disponible"));
    }
    return messagingFailure(sent, v);
  }
  const templateId = v.templateId?.trim();
  const template = templateId
    ? {
        templateId,
        params: Array.from({ length: 10 }, (_, i) => v[`param${i + 1}`]).filter(
          (p): p is string => typeof p === "string",
        ),
      }
    : undefined;
  const result = await ctx.messaging.sendAsUser({ ...input, ...(template ? { template } : {}) });
  if (result.status === "not_sent") {
    redirect(
      threadUrl(
        v.threadId ?? "",
        result.code === "template_required" ? "plantilla-requerida" : "sin-destinatario",
      ),
    );
  }
  if (result.status === "provider_pending") {
    redirect(threadUrl(v.threadId ?? "", "envio-no-disponible"));
  }
  if (result.status === "queued") {
    redirect(threadUrl(v.threadId ?? "", result.replayed ? "repetida" : "envio-en-cola"));
  }
  return messagingFailure(result, v);
}
