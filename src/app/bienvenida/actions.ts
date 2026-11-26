"use server";

import { redirect } from "next/navigation";
import { createFirstRun } from "@/modules/property/first-run";

export interface FirstRunState {
  error?: string;
}

export async function submitFirstRun(
  _previous: FirstRunState,
  form: FormData,
): Promise<FirstRunState> {
  const result = await createFirstRun(form);
  if (result.status === "error") return { error: result.message };
  redirect("/ingresar");
}
