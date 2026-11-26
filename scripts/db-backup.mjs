// pnpm db:backup [--out-dir DIR] [--db-url-env VAR --allow-remote]
// Dumps schema (reference) and data (restorable) of this slot's Postgres into the ignored
// .backups/slot-N/<UTC timestamp>/ directory, plus a manifest with migration versions,
// per-table row counts and SHA-256 checksums. Uses the pinned Supabase CLI, which runs
// pg_dump 17 in Docker. Prints paths and counts only, never connection secrets.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import pg from "pg";
import {
  EXCLUDED_TABLES,
  countCopyRows,
  describeUrl,
  fail,
  parseArgs,
  redact,
  resolveTarget,
  slotBackupDir,
} from "./lib/db-target.mjs";
import { ROOT, supabaseCliEnv } from "./lib/local-env.mjs";

const COMMAND = "db:backup";
let args;
try {
  args = parseArgs(process.argv.slice(2), {
    flags: ["--allow-remote"],
    options: ["--out-dir", "--db-url-env"],
  });
} catch (error) {
  fail(COMMAND, error.message);
}
const target = resolveTarget(COMMAND, args);
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = resolve(
  args.options["--out-dir"] ?? resolve(slotBackupDir(target.config.slot), stamp),
);
mkdirSync(outDir, { recursive: true, mode: 0o700 });
chmodSync(outDir, 0o700);

const cli = resolve(ROOT, "node_modules", ".bin", "supabase");
const cliEnv = { ...process.env, ...supabaseCliEnv(target.config) };
const targetArgs = target.kind === "local" ? ["--local"] : ["--db-url", target.url];

function dump(file, extra) {
  const result = spawnSync(cli, ["db", "dump", ...targetArgs, "-f", file, ...extra], {
    cwd: ROOT,
    env: cliEnv,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    console.error(redact(result.stderr ?? ""));
    fail(COMMAND, `pg_dump falló (${relative(ROOT, file)}).`);
  }
  chmodSync(file, 0o600);
  return readFileSync(file);
}

const label = target.kind === "local" ? `slot ${target.slot} (local)` : describeUrl(target.url);
console.log(`Respaldando ${label} en ${relative(ROOT, outDir) || outDir} ...`);

const schemaFile = resolve(outDir, "schema.sql");
const dataFile = resolve(outDir, "data.sql");
const schema = dump(schemaFile, []);
const data = dump(dataFile, [
  "--data-only",
  "--use-copy",
  ...EXCLUDED_TABLES.flatMap((t) => ["-x", t]),
]);

const db = new pg.Client({
  connectionString: target.url,
  ssl: target.kind === "remote" ? { rejectUnauthorized: false } : undefined,
});
let migrations = [];
let serverVersion = "";
try {
  await db.connect();
  migrations = (
    await db.query("select version from supabase_migrations.schema_migrations order by version")
  ).rows.map((r) => r.version);
  serverVersion = (await db.query("show server_version")).rows[0].server_version;
} catch (error) {
  fail(COMMAND, `no se pudo leer la versión de migraciones: ${redact(error.message)}`);
} finally {
  await db.end().catch(() => {});
}

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");
const git = spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" });
const tables = countCopyRows(data.toString("utf8"));
const manifest = {
  format: 1,
  createdAt: new Date().toISOString(),
  target: target.kind === "local" ? { kind: "local", slot: target.slot } : { kind: "remote" },
  gitCommit: git.status === 0 ? git.stdout.trim() : null,
  postgres: serverVersion,
  migrations,
  excludedTables: EXCLUDED_TABLES,
  files: {
    "data.sql": { sha256: sha256(data), bytes: data.length },
    "schema.sql": { sha256: sha256(schema), bytes: schema.length },
  },
  tables,
};
const manifestFile = resolve(outDir, "manifest.json");
writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });

const totalRows = Object.values(tables).reduce((a, b) => a + b, 0);
console.log(
  `Respaldo listo: ${Object.keys(tables).length} tablas, ${totalRows} filas ` +
    `(reservas: ${tables["public.reservations"] ?? 0}, usuarios: ${tables["auth.users"] ?? 0}), ` +
    `${migrations.length} migraciones.`,
);
console.log(`BACKUP_DIR=${outDir}`);
