// Local-only A19 rehearsal: snapshot this slot, restore to a NEW database in the same
// disposable Postgres container, compare row fingerprints, read through a scoped RPC,
// then drop only that new database. Does not reset or repoint the source/app database.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";
import { EXCLUDED_TABLES } from "./lib/db-target.mjs";
import { readEnvFile, slotConfig } from "./lib/local-env.mjs";
const env = { ...readEnvFile(), ...process.env };
const config = slotConfig();
const sourceUrl = new URL(env.POSADA_LOCAL_DB_URL ?? "");
if (
  env.POSADA_ENV_MODE !== "local" ||
  !["127.0.0.1", "localhost"].includes(sourceUrl.hostname) ||
  Number(sourceUrl.port) !== config.dbPort ||
  sourceUrl.pathname !== "/postgres"
)
  throw Error("Rehearsal requires this checkout's exact local disposable database");
const container = `supabase_db_${config.projectId}`;
const target = `posada_audit_restore_${Date.now()}`;
const outDir = resolve(".backups", `slot-${config.slot}`, target);
mkdirSync(outDir, { recursive: true, mode: 0o700 });
function docker(args, input) {
  const r = spawnSync("docker", ["exec", ...(input ? ["-i"] : []), container, ...args], {
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) throw Error(`Local recovery tool ${args[0]} failed: ${r.stderr.toString()}`);
  return r.stdout;
}
const source = new pg.Client({ connectionString: sourceUrl.href });
const targetUrl = new URL(sourceUrl);
targetUrl.pathname = `/${target}`;
const restored = new pg.Client({ connectionString: targetUrl.href });
let created = false;
let connected = false;
const started = Date.now();
async function fingerprints(db, tables) {
  const result = {};
  for (const t of tables) {
    const q = (v) => '"' + v.replaceAll('"', '""') + '"';
    result[`${t.schemaname}.${t.tablename}`] = (
      await db.query(
        `select count(*)::text count, md5(coalesce(string_agg(row_to_json(t)::text, E'\\n' order by row_to_json(t)::text), '')) hash from ${q(t.schemaname)}.${q(t.tablename)} t`,
      )
    ).rows[0];
  }
  return result;
}
try {
  await source.connect();
  await source.query("begin isolation level repeatable read read only");
  const snapshotAt = new Date().toISOString();
  const snapshot = (await source.query("select pg_export_snapshot() snapshot")).rows[0].snapshot;
  const tables = (
    await source.query(
      "select schemaname, tablename from pg_tables where schemaname in ('public','private','auth','storage','supabase_migrations') order by schemaname, tablename",
    )
  ).rows.filter((t) => !EXCLUDED_TABLES.includes(`${t.schemaname}.${t.tablename}`));
  // No other work mutates the assigned database during this rehearsal.
  const before = await fingerprints(source, tables);
  const dumpStarted = Date.now();
  const archive = docker([
    "pg_dump",
    "-U",
    "postgres",
    "-d",
    "postgres",
    "-Fc",
    `--snapshot=${snapshot}`,
    ...EXCLUDED_TABLES.map((t) => `--exclude-table-data=${t}`),
  ]);
  const dumpMs = Date.now() - dumpStarted;
  writeFileSync(resolve(outDir, "database.dump"), archive, { mode: 0o600 });
  docker(["createdb", "-U", "postgres", "-T", "template0", target]);
  created = true;
  const restoreStarted = Date.now();
  docker(["pg_restore", "-U", "supabase_admin", "-d", target, "--exit-on-error"], archive);
  const restoreMs = Date.now() - restoreStarted;
  await restored.connect();
  connected = true;
  const after = await fingerprints(restored, tables);
  if (JSON.stringify(before) !== JSON.stringify(after))
    throw Error(
      `Restore fingerprints differ: ${tables
        .filter(
          (t) =>
            JSON.stringify(before[`${t.schemaname}.${t.tablename}`]) !==
            JSON.stringify(after[`${t.schemaname}.${t.tablename}`]),
        )
        .map((t) => `${t.schemaname}.${t.tablename}`)
        .join(", ")}`,
    );
  const representative = (
    await restored.query(
      "select r.id, r.property_id, r.code, m.user_id from public.reservations r join public.memberships m on m.property_id=r.property_id and m.role='owner' where r.source='import' and r.status='checked_out' limit 1",
    )
  ).rows[0];
  if (!representative) throw Error("Run the A18 synthetic scenario before recovery");
  await restored.query("begin");
  await restored.query("select set_config('request.jwt.claims',$1,true)", [
    JSON.stringify({ sub: representative.user_id, role: "authenticated" }),
  ]);
  await restored.query("set local role authenticated");
  const financial = (
    await restored.query("select public.finance_reservation_summary($1,$2) summary", [
      representative.property_id,
      representative.id,
    ])
  ).rows[0].summary;
  if (
    financial.unreconciled !== false ||
    financial.folios.length !== 1 ||
    financial.folios[0].balance_minor !== "0"
  )
    throw Error("Restored public finance RPC did not preserve reconciled zero balance");
  const foreignRows = (
    await restored.query("select count(*)::int n from public.reservations where property_id<>$1", [
      representative.property_id,
    ])
  ).rows[0].n;
  if (foreignRows !== 0) throw Error("Restored property RLS leaked another property");
  const staged = (
    await source.query(
      "select token, sha256 from private.import_uploads where property_id=$1 and uploaded_by=$2 and file_name='A18-recuperacion.xlsx' order by uploaded_at desc limit 1",
      [representative.property_id, representative.user_id],
    )
  ).rows[0];
  if (!staged) throw Error("A18 staged recovery workbook missing");
  const upload = (
    await restored.query("select public.import_upload($1,'read',$2) upload", [
      representative.property_id,
      staged.token,
    ])
  ).rows[0].upload;
  if (
    !upload ||
    createHash("sha256").update(Buffer.from(upload.hex, "hex")).digest("hex") !== staged.sha256
  )
    throw Error("Restored private workbook bytes differ");
  await restored.query("rollback");
  const sequences = async (db) =>
    (
      await db.query(
        "select schemaname, sequencename, last_value::text from pg_sequences where schemaname in ('public','auth') order by schemaname,sequencename",
      )
    ).rows;
  if (JSON.stringify(await sequences(source)) !== JSON.stringify(await sequences(restored)))
    throw Error("Restored sequence values differ");
  const receipt = {
    mode: "fictional-local-only",
    isolation: "separate database, same disposable Postgres container; no hosted failover evidence",
    slot: config.slot,
    snapshotAt,
    verifiedAt: new Date().toISOString(),
    measuredUnbackedWindowMs: Date.now() - Date.parse(snapshotAt),
    dumpMs,
    restoreMs,
    totalMs: Date.now() - started,
    archiveSha256: createHash("sha256").update(archive).digest("hex"),
    archiveBytes: archive.length,
    tables: after,
    representativeReservationId: representative.id,
    stagedWorkbook: { token: staged.token, sha256: staged.sha256, verified: true },
    propertyIsolationVerified: true,
    publicFinanceSummary: financial,
    excluded: EXCLUDED_TABLES,
    limitations:
      "No external attachment/object store or real hosted TLS tested; owner RPO/RTO approval remains open",
  };
  writeFileSync(resolve(outDir, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n", {
    mode: 0o600,
  });
  console.log(
    JSON.stringify({
      receiptPath: resolve(outDir, "receipt.json"),
      tables: tables.length,
      dumpMs,
      restoreMs,
      totalMs: receipt.totalMs,
      representativeReservationId: representative.id,
      stagedWorkbook: { token: staged.token, sha256: staged.sha256, verified: true },
      propertyIsolationVerified: true,
    }),
  );
} finally {
  if (connected) await restored.end();
  if (created) docker(["dropdb", "-U", "postgres", target]);
  await source.end();
}
