// Runs the pinned Supabase CLI against this checkout's local slot.
// Usage: node scripts/supabase.mjs <start|keys|stop|status|gen-types|db-lint|cli ...args>
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT, readEnvFile, slotConfig, supabaseCliEnv, updateEnvFile } from "./lib/local-env.mjs";

const config = slotConfig();
const env = { ...process.env, ...supabaseCliEnv(config) };
const bin = resolve(ROOT, "node_modules", ".bin", "supabase");

function runSupabase(args, { capture = false } = {}) {
  const result = spawnSync(bin, args, {
    cwd: ROOT,
    env,
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
  return result.stdout ?? "";
}

function localStatus() {
  const output = runSupabase(["status", "--output", "json"], { capture: true });
  const start = output.indexOf("{");
  if (start < 0) throw new Error("No se pudo leer el estado local de Supabase.");
  return JSON.parse(output.slice(start));
}

/** Write the local URL/keys into .env.local so Next.js and tests use this slot. */
function writeLocalKeys() {
  const status = localStatus();
  updateEnvFile({
    POSADA_SLOT: String(config.slot),
    POSADA_ENV_MODE: "local",
    POSADA_APP_PORT: String(config.appPort),
    NEXT_PUBLIC_SUPABASE_URL: status.API_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: status.PUBLISHABLE_KEY,
    // Local disposable database only; used by integration tests and demo reset guards.
    POSADA_LOCAL_DB_URL: status.DB_URL,
    ...localEmailSettings(),
    ...localWhatsAppSettings(),
    ...localPaymentSettings(),
  });
  console.log(
    `Slot ${config.slot}: API ${status.API_URL}, DB puerto ${config.dbPort}, app http://127.0.0.1:${config.appPort}`,
  );
}

/**
 * P11 local e-mail mode: SMTP to this slot's mail catcher (nothing leaves the machine) and a
 * per-checkout inbound webhook secret. Only filled when e-mail is unset or already local, so
 * a hand-configured sandbox/live setup is never overwritten.
 */
function localEmailSettings() {
  const current = readEnvFile();
  const mode = current.POSADA_EMAIL_MODE;
  if (mode && mode !== "local") return {};
  return {
    POSADA_EMAIL_MODE: "local",
    // Matches the fictional demo account in supabase/seed.sql.
    POSADA_EMAIL_ACCOUNT_REF: current.POSADA_EMAIL_ACCOUNT_REF || "demo-volcan-correo",
    POSADA_EMAIL_SMTP_HOST: "127.0.0.1",
    POSADA_EMAIL_SMTP_PORT: String(config.mailSmtpPort),
    POSADA_EMAIL_INBOUND_SECRET:
      current.POSADA_EMAIL_INBOUND_SECRET || randomBytes(32).toString("hex"),
    // Local mail catcher web/API (tests read delivered messages here).
    POSADA_MAIL_CATCHER_URL: `http://127.0.0.1:${config.smtpPort}`,
  };
}

/**
 * P12 local WhatsApp mode: the Cloud API adapter talks only to a loopback Graph API (a local
 * fake; nothing reaches Meta) and the webhook uses per-checkout fictional secrets. Sending
 * stays unavailable until a property also has an enabled WhatsApp row in channel_accounts
 * (none is seeded). Only filled when WhatsApp is unset or already local.
 */
function localWhatsAppSettings() {
  const current = readEnvFile();
  const mode = current.POSADA_WHATSAPP_MODE;
  if (mode && mode !== "local") return {};
  return {
    POSADA_WHATSAPP_MODE: "local",
    // Fictional Cloud API phone-number ID used by tests and local rehearsal.
    POSADA_WHATSAPP_ACCOUNT_REF: current.POSADA_WHATSAPP_ACCOUNT_REF || "100000000000001",
    POSADA_WHATSAPP_ACCESS_TOKEN:
      current.POSADA_WHATSAPP_ACCESS_TOKEN || `local-${randomBytes(16).toString("hex")}`,
    POSADA_WHATSAPP_APP_SECRET:
      current.POSADA_WHATSAPP_APP_SECRET || randomBytes(32).toString("hex"),
    POSADA_WHATSAPP_VERIFY_TOKEN:
      current.POSADA_WHATSAPP_VERIFY_TOKEN || randomBytes(16).toString("hex"),
    // Where a local fake Graph API would listen; no real Meta endpoint in local mode.
    POSADA_WHATSAPP_GRAPH_BASE_URL: `http://127.0.0.1:${config.appPort + 1000}`,
  };
}

/**
 * P08 local payments: the SIMULATED TEST provider (no real processor, card or money) with a
 * per-checkout webhook secret. Only filled when payments are unset or already simulated, so a
 * hand-configured setup is never overwritten.
 */
function localPaymentSettings() {
  const current = readEnvFile();
  const provider = current.POSADA_PAYMENT_PROVIDER;
  if (provider && provider !== "simulado") return {};
  return {
    POSADA_PAYMENT_PROVIDER: "simulado",
    POSADA_PAYMENT_ACCOUNT_REF: current.POSADA_PAYMENT_ACCOUNT_REF || "demo-volcan-pagos-prueba",
    POSADA_PAYMENT_WEBHOOK_SECRET:
      current.POSADA_PAYMENT_WEBHOOK_SECRET || randomBytes(32).toString("hex"),
  };
}

const [command, ...rest] = process.argv.slice(2);

{
  switch (command) {
    case "start":
      // The CLI can print privileged local keys on stdout. Keep them out of
      // routine setup logs; progress/errors still go to stderr.
      runSupabase(["start", ...rest], { capture: true });
      writeLocalKeys();
      break;
    case "keys":
      writeLocalKeys();
      break;
    case "stop":
      runSupabase(["stop", ...rest]);
      break;
    case "status":
      // Routine diagnostics report endpoints, never credential values.
      console.log(
        `Slot ${config.slot}: API ${localStatus().API_URL}, DB puerto ${config.dbPort}, app http://127.0.0.1:${config.appPort}`,
      );
      break;
    case "gen-types": {
      const types = runSupabase(["gen", "types", "typescript", "--local", "--schema", "public"], {
        capture: true,
      });
      const target = resolve(ROOT, "src", "platform", "supabase", "database.types.ts");
      writeFileSync(target, types);
      spawnSync(resolve(ROOT, "node_modules", ".bin", "prettier"), ["--write", target], {
        cwd: ROOT,
        stdio: "inherit",
      });
      console.log(`Tipos generados en ${target}`);
      break;
    }
    case "db-lint":
      runSupabase(["db", "lint", "--local", "--level", "warning", "--fail-on", "error", ...rest]);
      break;
    case "cli":
      runSupabase(rest);
      break;
    default:
      console.error(
        "Uso: node scripts/supabase.mjs <start|keys|stop|status|gen-types|db-lint|cli ...>",
      );
      process.exit(2);
  }
}
