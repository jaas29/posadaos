import type { MessagingService } from "@/modules/messaging";

/** The paginated public read computes its exact total before limiting the visible rows. */
export function readInboxForDay(messaging: Pick<MessagingService, "listThreadsAwaitingReplyPage">) {
  return messaging.listThreadsAwaitingReplyPage({ limit: 50, offset: 0 });
}
