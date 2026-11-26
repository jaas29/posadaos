import { z } from "zod";

// Only public values here. Privileged Supabase keys are never read by the web app.
const publicEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(20),
  POSADA_ENV_MODE: z.enum(["local", "staging", "live"]).default("local"),
});

export type PublicConfig = z.infer<typeof publicEnvSchema>;

let cached: PublicConfig | undefined;

export function getPublicConfig(): PublicConfig {
  if (cached) return cached;
  const parsed = publicEnvSchema.safeParse({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    POSADA_ENV_MODE: process.env.POSADA_ENV_MODE,
  });
  if (!parsed.success) {
    throw new Error(
      "Configuración incompleta: defina NEXT_PUBLIC_SUPABASE_URL y NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (ejecute `pnpm db:start`).",
    );
  }
  cached = parsed.data;
  return cached;
}
