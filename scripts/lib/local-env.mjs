// Per-checkout local environment: worktree slot -> app port, Supabase project id and ports.
// Slot N (0-19): app port 3100+N; Supabase ports 55000+20N .. 55000+20N+9.
// Slots 10-19 are meant for throwaway checkouts (for example a clean-install rehearsal).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "..", "..");
export const ENV_FILE = resolve(ROOT, ".env.local");

export function readEnvFile(path = ENV_FILE) {
  if (!existsSync(path)) return {};
  const values = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    values[match[1]] = match[2].replace(/^"(.*)"$/, "$1");
  }
  return values;
}

/** Merge keys into .env.local, preserving unrelated lines and comments. */
export function updateEnvFile(updates, path = ENV_FILE) {
  const lines = existsSync(path) ? readFileSync(path, "utf8").split(/\r?\n/) : [];
  const pending = new Map(Object.entries(updates));
  const next = lines.map((line) => {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=/);
    if (match && pending.has(match[1])) {
      const value = pending.get(match[1]);
      pending.delete(match[1]);
      return `${match[1]}=${value}`;
    }
    return line;
  });
  while (next.length && next[next.length - 1] === "") next.pop();
  for (const [key, value] of pending) next.push(`${key}=${value}`);
  writeFileSync(path, `${next.join("\n")}\n`);
}

export function currentSlot() {
  const raw = process.env.POSADA_SLOT ?? readEnvFile().POSADA_SLOT ?? "0";
  const slot = Number(raw);
  if (!Number.isInteger(slot) || slot < 0 || slot > 19) {
    throw new Error(`POSADA_SLOT debe ser un entero entre 0 y 19 (valor: ${raw})`);
  }
  return slot;
}

export function slotConfig(slot = currentSlot()) {
  const base = 55000 + slot * 20;
  return {
    slot,
    projectId: `posada-slot-${slot}`,
    appPort: 3100 + slot,
    shadowPort: base,
    apiPort: base + 1,
    dbPort: base + 2,
    studioPort: base + 3,
    smtpPort: base + 4,
    // SMTP listener of the local mail catcher (P11 local e-mail mode). smtpPort is its web/API.
    mailSmtpPort: base + 5,
    analyticsPort: base + 7,
    inspectorPort: base + 8,
    poolerPort: base + 9,
  };
}

/** Environment overrides understood by the Supabase CLI (SUPABASE_<SECTION>_<KEY>). */
export function supabaseCliEnv(config = slotConfig()) {
  return {
    SUPABASE_PROJECT_ID: config.projectId,
    SUPABASE_API_PORT: String(config.apiPort),
    SUPABASE_DB_PORT: String(config.dbPort),
    SUPABASE_DB_SHADOW_PORT: String(config.shadowPort),
    SUPABASE_DB_POOLER_PORT: String(config.poolerPort),
    SUPABASE_STUDIO_PORT: String(config.studioPort),
    SUPABASE_LOCAL_SMTP_PORT: String(config.smtpPort),
    SUPABASE_LOCAL_SMTP_SMTP_PORT: String(config.mailSmtpPort),
    SUPABASE_ANALYTICS_PORT: String(config.analyticsPort),
    SUPABASE_EDGE_RUNTIME_INSPECTOR_PORT: String(config.inspectorPort),
    SUPABASE_AUTH_SITE_URL: `http://127.0.0.1:${config.appPort}`,
  };
}

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function isLocalUrl(value) {
  try {
    return LOCAL_HOSTS.has(new URL(value).hostname);
  } catch {
    return false;
  }
}
