"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { clearPreferredProperty } from "@/platform/current-property";
import { createUserClient } from "@/platform/supabase/server";

export interface SignInState {
  error?: string;
  email?: string;
}

const credentialsSchema = z.object({
  email: z.email({ message: "Ingrese un correo electrónico válido." }),
  password: z.string().min(1, { message: "Ingrese su contraseña." }),
});

export async function signIn(_previous: SignInState, formData: FormData): Promise<SignInState> {
  const email = String(formData.get("email") ?? "").trim();
  const parsed = credentialsSchema.safeParse({ email, password: formData.get("password") });
  if (!parsed.success) return { error: parsed.error.issues[0]!.message, email };

  const supabase = await createUserClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) {
    const unavailable = error.status === undefined || error.status >= 500;
    return {
      error: unavailable
        ? "El servicio de autenticación no responde. Intente de nuevo en unos minutos."
        : "Correo o contraseña incorrectos.",
      email,
    };
  }
  redirect("/hoy");
}

export async function signOut() {
  const supabase = await createUserClient();
  await supabase.auth.signOut();
  await clearPreferredProperty();
  redirect("/ingresar");
}
