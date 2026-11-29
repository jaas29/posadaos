"use server";

import { redirect } from "next/navigation";
import { readEmailConfig } from "@/modules/email/config";
import { queueEmailTest } from "@/modules/email/test-send";
import { configFailure, type ConfigFormState } from "../_lib/form-state";
import { requireConfigStaff } from "../_lib/services";

export async function queueEmailTestAction(_prev: ConfigFormState, formData: FormData) {
  const { actor, client } = await requireConfigStaff();
  const recipient = String(formData.get("recipient") ?? "");
  const requestId = String(formData.get("requestId") ?? "");
  const result = await queueEmailTest(client, actor, readEmailConfig(), { recipient, requestId });
  if (result.status !== "ok") return configFailure(result, { recipient });
  redirect(`/configuracion/canales?resultado=correo-prueba&prueba=${result.data}`);
}
