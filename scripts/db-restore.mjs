// pnpm db:restore [--from DIR] [--allow-schema-drift] [--db-url-env VAR --allow-remote]
// Local (default): verifies the backup checksums and migration versions, recreates this
// slot's database from migrations WITHOUT the demo seed (`supabase db reset --local
// --no-seed`), loads data.sql in one transaction with triggers disabled, and compares
// every table's row count with the manifest. Fails loudly on any mismatch.
// Remote (explicit --allow-remote): never resets; refuses unless the target already has the
// same migrations and holds no reservations or users (a freshly `supabase db push`ed project).
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import pg from "pg";
import {
  describeUrl,
  fail,
  latestBackup,
  parseArgs,
  pgEnv,
  redact,
  repoMigrations,
  resolveTarget,
  toolContainer,
} from "./lib/db-target.mjs";
import { ROOT } from "./lib/local-env.mjs";

const COMMAND = "db:restore";
let args;
try {
  args = parseArgs(process.argv.slice(2), {
    flags: ["--allow-remote", "--allow-schema-drift"],
    options: ["--from", "--db-url-env"],
  });
} catch (error) {
  fail(COMMAND, error.message);
}
const target = resolveTarget(COMMAND, args);
const fromDir = args.options["--from"]
  ? resolve(args.options["--from"])
  : latestBackup(target.config.slot);
if (!fromDir || !existsSync(resolve(fromDir, "manifest.json"))) {
  fail(COMMAND, "no hay respaldo; ejecute `pnpm db:backup` o indique --from DIR.");
}

// 1. Integrity: checksum of the data file must match the manifest.
const manifest = JSON.parse(readFileSync(resolve(fromDir, "manifest.json"), "utf8"));
if (manifest.format !== 1)
  fail(COMMAND, `formato de manifiesto no soportado (${manifest.format}).`);
const data = readFileSync(resolve(fromDir, "data.sql"));
const digest = createHash("sha256").update(data).digest("hex");
if (digest !== manifest.files["data.sql"].sha256) {
  fail(COMMAND, "la suma SHA-256 de data.sql no coincide con el manifiesto (archivo alterado).");
}

// 2. Schema compatibility: data-only restores need the same migration set.
const repo = repoMigrations();
const unknown = manifest.migrations.filter((v) => !repo.includes(v));
if (unknown.length) {
  fail(COMMAND, `el respaldo usa migraciones que este checkout no tiene: ${unknown.join(", ")}.`);
}
const newer = repo.filter((v) => !manifest.migrations.includes(v));
if (newer.length && !args.flags.has("--allow-schema-drift")) {
  fail(
    COMMAND,
    `este checkout tiene migraciones posteriores al respaldo (${newer.join(", ")}). ` +
      "Restaure con el commit del respaldo o use --allow-schema-drift tras revisarlas.",
  );
}

const tables = Object.keys(manifest.tables);
const quoted = (t) =>
  t
    .split(".")
    .map((p) => `"${p}"`)
    .join(".");
const ssl = target.kind === "remote" ? { rejectUnauthorized: false } : undefined;

async function withDb(fn) {
  const db = new pg.Client({ connectionString: target.url, ssl });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end().catch(() => {});
  }
}

// Tables in the backup that the target lacks (e.g. a hosted project's Storage schema or newer
// Supabase Auth tables). Skipped only when the backup holds no rows for them.
let missing = [];
const present = () => tables.filter((t) => !missing.includes(t));

async function counts(db) {
  const result = {};
  for (const t of present()) {
    result[t] = Number((await db.query(`select count(*) as n from ${quoted(t)}`)).rows[0].n);
  }
  return result;
}

const label = target.kind === "local" ? `slot ${target.slot} (local)` : describeUrl(target.url);
console.log(`Restaurando ${relative(ROOT, fromDir) || fromDir} en ${label} ...`);
const started = Date.now();

// 3. Prepare a fresh target.
if (target.kind === "local") {
  for (const cmd of [["cli", "db", "reset", "--local", "--no-seed"], ["keys"]]) {
    const r = spawnSync(process.execPath, [resolve(ROOT, "scripts", "supabase.mjs"), ...cmd], {
      cwd: ROOT,
      stdio: ["ignore", "ignore", "inherit"],
    });
    if (r.status !== 0) fail(COMMAND, "no se pudo recrear la base local desde las migraciones.");
  }
} else {
  await withDb(async (db) => {
    const applied = (
      await db.query("select version from supabase_migrations.schema_migrations order by version")
    ).rows.map((r) => r.version);
    if (JSON.stringify(applied) !== JSON.stringify(manifest.migrations)) {
      fail(
        COMMAND,
        "las migraciones del destino no coinciden con el respaldo; ejecute supabase db push.",
      );
    }
    for (const t of ["public.reservations", "auth.users"]) {
      const n = Number((await db.query(`select count(*) as n from ${quoted(t)}`)).rows[0].n);
      if (n > 0) fail(COMMAND, `el destino no está vacío (${t}: ${n}); no se sobrescriben datos.`);
    }
  });
}

// 4a. Compare the backup's tables with the target's.
missing = await withDb(async (db) => {
  const { rows } = await db.query(
    "select table_schema || '.' || table_name as t from information_schema.tables where table_type = 'BASE TABLE'",
  );
  const existing = new Set(rows.map((r) => r.t));
  return tables.filter((t) => !existing.has(t));
});
const missingWithRows = missing.filter((t) => manifest.tables[t] > 0);
if (missingWithRows.length) {
  fail(
    COMMAND,
    `el destino no tiene tablas con datos en el respaldo (${missingWithRows.join(", ")}); ` +
      "actualice la CLI/servicios locales antes de restaurar.",
  );
}
if (missing.length) {
  console.log(
    `Se omiten ${missing.length} tablas vacías que el destino no tiene (${missing.join(", ")}).`,
  );
}
// Empty tables carry no data; skipping their COPY blocks also tolerates column differences
// between a newer hosted Supabase Auth schema and the local one.
const skipSet = new Set(tables.filter((t) => manifest.tables[t] === 0).map(quoted));
for (const t of missing) skipSet.add(quoted(t));
let body = data;
if (skipSet.size) {
  const out = [];
  let skipping = false;
  for (const line of data.toString("utf8").split("\n")) {
    if (!skipping) {
      const m = /^COPY ("[^"]+"\."[^"]+") /.exec(line);
      if (m && skipSet.has(m[1])) {
        skipping = true;
        continue;
      }
      out.push(line);
    } else if (line === "\\.") {
      skipping = false;
    }
  }
  body = Buffer.from(out.join("\n"), "utf8");
}

// 4b. Rows created by migrations (permissions, currencies...) are replaced by the backup copy.
const occupied = await withDb(async (db) =>
  Object.entries(await counts(db))
    .filter(([, n]) => n > 0)
    .map(([t]) => t),
);
const prelude =
  "SET session_replication_role = replica;\n" +
  (occupied.length ? `TRUNCATE ${occupied.map(quoted).join(", ")} CASCADE;\n` : "");

const psqlArgs =
  target.kind === "local"
    ? ["exec", "-i", target.container, "psql", "-U", "postgres", "-d", "postgres"]
    : [
        "exec",
        "-i",
        ...Object.keys(pgEnv(target.url)).flatMap((k) => ["-e", k]),
        toolContainer(target.config),
        "psql",
      ];
const child = spawn(
  "docker",
  [...psqlArgs, "-q", "-v", "ON_ERROR_STOP=1", "--single-transaction"],
  {
    env: target.kind === "local" ? process.env : { ...process.env, ...pgEnv(target.url) },
    stdio: ["pipe", "ignore", "pipe"],
  },
);
let stderr = "";
child.stderr.on("data", (chunk) => (stderr += chunk));
// psql may exit early on an error; report its stderr instead of crashing on EPIPE.
child.stdin.on("error", () => {});
child.stdin.write(prelude);
child.stdin.end(body);
const code = await new Promise((done) => child.on("close", done));
if (code !== 0) {
  console.error(redact(stderr));
  fail(COMMAND, "la carga de datos falló; la transacción se revirtió.");
}

// 5. Verify every table against the manifest.
const after = await withDb(counts);
const mismatches = present().filter((t) => after[t] !== manifest.tables[t]);
if (mismatches.length) {
  for (const t of mismatches)
    console.error(`  ${t}: esperado ${manifest.tables[t]}, hay ${after[t]}`);
  fail(COMMAND, "los conteos restaurados no coinciden con el respaldo.");
}
const seconds = ((Date.now() - started) / 1000).toFixed(1);
console.log(
  `Restauración verificada: ${present().length} tablas coinciden con el manifiesto ` +
    `(reservas: ${after["public.reservations"] ?? 0}, usuarios: ${after["auth.users"] ?? 0}) ` +
    `en ${seconds} s. Las sesiones anteriores no se restauran: inicie sesión de nuevo.`,
);
