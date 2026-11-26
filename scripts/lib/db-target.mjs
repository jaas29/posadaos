// Shared target resolution and guardrails for db:backup / db:restore.
// Default target: this checkout's local slot database. A non-local target needs both an
// environment variable that holds its connection URL (never a CLI argument, so it stays out
// of shell history) and the explicit --allow-remote flag. Connection secrets are never printed.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT, isLocalUrl, readEnvFile, slotConfig } from "./local-env.mjs";

export const BACKUP_ROOT = resolve(ROOT, ".backups");

/**
 * Ephemeral or credential-like auth rows that a backup deliberately omits: sessions,
 * refresh tokens, one-time tokens and login flow state. Users sign in again after restore.
 */
export const EXCLUDED_TABLES = [
  "auth.sessions",
  "auth.refresh_tokens",
  "auth.mfa_amr_claims",
  "auth.mfa_challenges",
  "auth.flow_state",
  "auth.one_time_tokens",
  "auth.audit_log_entries",
];

export function fail(command, reason) {
  console.error(`${command} cancelado: ${reason}`);
  process.exit(1);
}

export function parseArgs(argv, { flags = [], options = [] }) {
  const result = { flags: new Set(), options: {} };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (flags.includes(arg)) result.flags.add(arg);
    else if (options.includes(arg) && argv[i + 1] !== undefined) result.options[arg] = argv[++i];
    else throw new Error(`Argumento no reconocido: ${arg}`);
  }
  return result;
}

/** Replace any password-bearing URL in text with a redacted form. */
export function redact(text) {
  return String(text)
    .replace(/(postgres(?:ql)?:\/\/[^:/\s]+:)[^@\s]+@/gi, "$1***@")
    .replace(/(PGPASSWORD=)\S+/g, "$1***");
}

export function describeUrl(url) {
  try {
    const u = new URL(url);
    return `${u.hostname}:${u.port || "5432"}${u.pathname}`;
  } catch {
    return "(URL no válida)";
  }
}

/**
 * Resolve the database to operate on. Returns
 *   { kind: "local", url, container, slot } or { kind: "remote", url, envName }.
 */
export function resolveTarget(command, args) {
  const env = { ...readEnvFile(), ...process.env };
  const config = slotConfig();
  const envName = args.options["--db-url-env"];
  const allowRemote = args.flags.has("--allow-remote");

  if (envName) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(envName))
      fail(command, "--db-url-env debe ser un nombre de variable.");
    const url = env[envName];
    if (!url) fail(command, `la variable ${envName} no está definida.`);
    if (!isLocalUrl(url)) {
      if (!allowRemote) {
        fail(
          command,
          `${envName} apunta a un destino no local (${describeUrl(url)}). ` +
            "Use --allow-remote solo si es intencional y tiene autorización.",
        );
      }
      return { kind: "remote", url, envName, config };
    }
    // A local URL from an env var is treated as the slot database below.
  }

  if (env.POSADA_ENV_MODE && env.POSADA_ENV_MODE !== "local") {
    fail(command, `POSADA_ENV_MODE=${env.POSADA_ENV_MODE}; el modo local requiere "local".`);
  }
  const url = env.POSADA_LOCAL_DB_URL;
  if (!url) fail(command, "falta POSADA_LOCAL_DB_URL; ejecute `pnpm db:start` primero.");
  if (!isLocalUrl(url)) fail(command, "POSADA_LOCAL_DB_URL apunta a un destino no local.");
  if (existsSync(resolve(ROOT, "supabase", ".temp", "project-ref"))) {
    fail(command, "la CLI está vinculada a un proyecto remoto (supabase/.temp/project-ref).");
  }
  const container = `supabase_db_${config.projectId}`;
  const running = spawnSync("docker", ["inspect", "-f", "{{.State.Running}}", container], {
    encoding: "utf8",
  });
  if (running.status !== 0 || running.stdout.trim() !== "true") {
    fail(command, `el contenedor ${container} no está en ejecución; ejecute \`pnpm db:start\`.`);
  }
  return { kind: "local", url, container, slot: config.slot, config };
}

/** Container that provides pg_dump/psql 17 binaries (the slot's local database). */
export function toolContainer(config) {
  return `supabase_db_${config.projectId}`;
}

/** PG* environment variables for a URL so the password never appears in argv. */
export function pgEnv(url) {
  const u = new URL(url);
  return {
    PGHOST: u.hostname,
    PGPORT: u.port || "5432",
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: u.pathname.replace(/^\//, "") || "postgres",
    PGSSLMODE: u.searchParams.get("sslmode") ?? "require",
  };
}

export function slotBackupDir(slot) {
  return resolve(BACKUP_ROOT, `slot-${slot}`);
}

export function latestBackup(slot) {
  const dir = slotBackupDir(slot);
  if (!existsSync(dir)) return null;
  const entries = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(resolve(dir, e.name, "manifest.json")))
    .map((e) => e.name)
    .sort();
  return entries.length ? resolve(dir, entries[entries.length - 1]) : null;
}

/** Migration versions committed in this checkout (filename prefix before "_"). */
export function repoMigrations() {
  return readdirSync(resolve(ROOT, "supabase", "migrations"))
    .filter((f) => f.endsWith(".sql"))
    .map((f) => f.split("_")[0])
    .sort();
}

/** Rows per table, counted from COPY blocks of a data-only plain dump. */
export function countCopyRows(sql) {
  const tables = {};
  let current = null;
  for (const line of sql.split("\n")) {
    if (current === null) {
      const m = line.match(/^COPY "([^"]+)"\."([^"]+)" .* FROM stdin;$/);
      if (m) {
        current = `${m[1]}.${m[2]}`;
        tables[current] = 0;
      }
    } else if (line === "\\.") {
      current = null;
    } else {
      tables[current] += 1;
    }
  }
  return tables;
}
