import "server-only";
import {
  createAssistantService,
  createAssistantStore,
  selectProvider,
  type AssistantReadPorts,
} from "@/modules/assistant";
import { createReportingService } from "@/modules/reporting";
import { createOperationsService } from "@/modules/operations";
import { authorize } from "@/modules/access";
import { createFinanceService } from "@/modules/finance";
import { createMessagingService } from "@/modules/messaging";
import { createGuestService, createStayService } from "@/modules/reservations";
import { createUserClient } from "@/platform/supabase/server";
import { getRateContext } from "../../tarifas/_lib/context";
import { requireStaff } from "../../staff-context";

export interface AssistantAvailability {
  state: "ready" | "unavailable";
  isDemo: boolean;
  message: string | null;
}

async function selection() {
  const context = await requireStaff();
  const client = await createUserClient();
  const store = createAssistantStore(client, context.actor);
  const settings = await store.getSettings();
  const selected = selectProvider(context.actor, settings.status === "ok" ? settings.data : null);
  return { context, client, store, selected };
}

/** Whether the assistant can answer for this staff member's property (no model call). */
export async function getAssistantAvailability(): Promise<AssistantAvailability> {
  const { selected } = await selection();
  return selected.state === "ready"
    ? { state: "ready", isDemo: selected.isDemo, message: null }
    : { state: "unavailable", isDemo: false, message: selected.message };
}

/**
 * Assistant service for the signed-in staff member. Every port is another module's public
 * READ operation on the user-scoped client, so RLS and permissions are rechecked per read.
 * Finance balances come from the P07 FinanceReadService; unreconciled balances stay unknown.
 */
export async function requireAssistant() {
  const { context, client, store, selected } = await selection();
  const { actor, reservations } = context;
  const guests = createGuestService(client, actor);
  const messaging = createMessagingService(client, actor, { guests });
  const finance = createFinanceService(client, actor);
  const stays = createStayService(client, actor, finance);
  const rates = (await getRateContext()).service;
  const ports: AssistantReadPorts = {
    getThread: (id) => messaging.getThread(id),
    getReservation: (id) => reservations.getReservation(id),
    searchReservations: (input) => reservations.searchReservations(input),
    getStayStatus: (id) => stays.getStayStatus(id),
    getCalendar: (range) => reservations.getCalendar(range),
    listRatePlans: () => rates.listPlans(),
    quote: (request) => rates.quote(request),
    finance,
    reporting: createReportingService(client, actor),
    listTasks: () =>
      authorize(actor, "operations.manage")
        ? createOperationsService(client, actor, reservations).listTasks({
            status: ["open", "in_progress"],
          })
        : Promise.resolve({
            status: "denied",
            code: "permission_denied",
            message: "Su rol no puede consultar las tareas de este hotel.",
          }),
  };
  return {
    actor,
    assistant: createAssistantService({
      actor,
      ports,
      store,
      provider: selected.state === "ready" ? selected.provider : null,
      unavailableMessage: selected.state === "unavailable" ? selected.message : undefined,
    }),
  };
}
