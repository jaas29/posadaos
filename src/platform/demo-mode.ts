// Public-demo safeguard. POSADA_DEMO_MODE=1 marks an installation that holds fictional data
// only (for example a hosted demo): every page shows a visible banner and every outbound
// provider path (messages, payments, channels) is disabled regardless of configuration.
// Server-only environment variable: client bundles read it as unset, which is safe because
// provider senders are resolved on the server.

export const DEMO_BANNER_TEXT = "DEMO — datos ficticios";

export function isDemoMode(env: Record<string, string | undefined> = process.env): boolean {
  return env.POSADA_DEMO_MODE === "1";
}

/** True when nothing may leave the application towards an external provider. */
export function outboundProvidersDisabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return isDemoMode(env);
}
