"use server";

// Simulated test provider: guest action on its hosted checkout page. Only this "provider"
// changes its own records and then sends a signed webhook; the redirect that follows only
// shows the return page and never marks anything paid.
import type { Route } from "next";
import { redirect } from "next/navigation";
import {
  readPaymentConfig,
  resolvePaymentProvider,
  type SimulatedProvider,
} from "@/modules/payments";
import { localChannelPool } from "@/platform/local-db";

export async function completeSimulatedCheckout(formData: FormData) {
  const reference = String(formData.get("reference") ?? "");
  const outcome = formData.get("outcome") === "decline" ? "decline" : "approve";
  const config = readPaymentConfig();
  const sql = config.state === "configured" ? await localChannelPool() : null;
  const provider = resolvePaymentProvider(config, sql) as SimulatedProvider | null;
  if (!provider || !/^simcs_[a-f0-9]{32}$/.test(reference))
    redirect("/pago/simulado/no-disponible" as Route);
  await provider.completeHostedCheckout(reference, outcome);
  redirect(`/pago/resultado/${reference}` as Route);
}
