"use server";

// Assistant server actions. Each one rechecks the session, role and property scope through
// requireAssistant(), returns a suggestion and performs no business write: they never save a
// draft, send a message, or change a reservation. Staff use the normal forms for that.
import {
  assistantError,
  isBlocked,
  type AnswerState,
  type ReplyState,
  type SummaryState,
} from "./state";
import { requireAssistant } from "./services";

export async function suggestReplyAction(threadId: string): Promise<ReplyState> {
  const { assistant } = await requireAssistant();
  const result = await assistant.suggestReply(String(threadId ?? ""));
  if (result.status !== "ok") return assistantError(result);
  return {
    status: "ok",
    text: result.data.text,
    meta: result.data.meta,
    blocked: isBlocked(result.data.meta),
  };
}

export async function summarizeReservationAction(reservationId: string): Promise<SummaryState> {
  const { assistant } = await requireAssistant();
  const result = await assistant.summarizeReservation(String(reservationId ?? ""));
  if (result.status !== "ok") return assistantError(result);
  return {
    status: "ok",
    summary: result.data.summary,
    highlights: result.data.highlights,
    meta: result.data.meta,
  };
}

export async function askAssistantAction(
  _prev: AnswerState,
  formData: FormData,
): Promise<AnswerState> {
  const question = String(formData.get("question") ?? "");
  const { assistant } = await requireAssistant();
  const result = await assistant.answer(question);
  if (result.status !== "ok") return { ...assistantError(result), question };
  return {
    status: "ok",
    answer: result.data.answer,
    meta: result.data.meta,
    proposals: result.data.proposals,
    question,
  };
}
