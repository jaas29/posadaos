import type { Metadata } from "next";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import {
  hasSetupToken,
  SETUP_TOKEN_REQUIRED,
  SETUP_UNAVAILABLE,
} from "@/modules/property/first-run";
import { createUserClient } from "@/platform/supabase/server";
import { Alert } from "@/ui/alert";
import { FirstRunForm } from "./first-run-form";

export const metadata: Metadata = { title: "Configuración inicial", robots: { index: false } };

export default async function FirstRunPage() {
  await connection();
  const supabase = await createUserClient();
  const { data: available, error } = await supabase.rpc("first_run_available");
  if (available === false) redirect("/ingresar");

  return (
    <main id="contenido" tabIndex={-1} className="ui-sign-in">
      <div className="ui-sign-in-surface !w-full max-w-2xl space-y-6">
        <div className="space-y-2">
          <p className="text-lg font-bold tracking-tight">PosadaOS</p>
          <h1 className="text-[28px] font-semibold leading-tight tracking-tight">
            Configuración inicial
          </h1>
        </div>
        {error || available !== true ? (
          <Alert tone="error">{SETUP_UNAVAILABLE}</Alert>
        ) : hasSetupToken() ? (
          <FirstRunForm />
        ) : (
          <Alert tone="warning">{SETUP_TOKEN_REQUIRED}</Alert>
        )}
      </div>
    </main>
  );
}
