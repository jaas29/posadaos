// pnpm db:backup:verify — scripted backup/restore round trip on THIS slot's local database.
// Destructive to the slot's disposable data (it runs demo:reset). Fictional data only.
//
// 1. guardrail checks: a non-local URL is refused without --allow-remote, and its password
//    never appears in the output
// 2. demo:reset, then create fictional reservations through the reservation module
// 3. fingerprint every backed-up table (row count + md5 of all rows), then pnpm db:backup
// 4. demo:reset again and confirm the created reservations are gone
// 5. pnpm db:restore and confirm every fingerprint is identical
// 6. sign in again, read the reservations through the module, and create a new one
//    (proves auth rows, RLS and sequences survived)
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type pg from "pg";
import { addDays } from "@/contracts/dates";
import {
  TYPES,
  USERS,
  adminDb,
  assertLocal,
  futureNight,
  newKey,
  signedIn,
  stay,
} from "../tests/integration/helpers";

const ROOT = resolve(import.meta.dirname, "..");

function step(message: string) {
  console.log(`\n== ${message}`);
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) {
    console.error(`FALLO: ${message}`);
    process.exit(1);
  }
  console.log(`  ok  ${message}`);
}

function run(script: string, args: string[] = [], env: NodeJS.ProcessEnv = process.env) {
  const result = spawnSync(process.execPath, [resolve(ROOT, "scripts", script), ...args], {
    cwd: ROOT,
    env,
    encoding: "utf8",
  });
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

function mustRun(script: string, args: string[] = []) {
  const result = run(script, args);
  if (result.status !== 0) {
    console.error(result.output);
    console.error(`FALLO: ${script} terminó con ${result.status}`);
    process.exit(1);
  }
  return result.output;
}

async function fingerprint(db: pg.Pool, tables: string[]) {
  const result: Record<string, string> = {};
  for (const table of tables) {
    const name = table
      .split(".")
      .map((p) => `"${p}"`)
      .join(".");
    const { rows } = await db.query<{ n: string; h: string }>(
      `select count(*) as n, md5(coalesce(string_agg(t::text, E'\\n' order by t::text), '')) as h
       from ${name} t`,
    );
    result[table] = `${rows[0]!.n}:${rows[0]!.h}`;
  }
  return result;
}

async function main() {
  const url = process.env.POSADA_LOCAL_DB_URL;
  if (!url) throw new Error("POSADA_LOCAL_DB_URL no está definido; ejecute `pnpm db:start`.");
  assertLocal(url);
  const started = Date.now();

  step("Guardas: destino remoto sin --allow-remote");
  const secret = "s3creto-no-imprimir";
  const remoteEnv = {
    ...process.env,
    POSADA_VERIFY_REMOTE_URL: `postgresql://postgres:${secret}@db.example.invalid:5432/postgres`,
  };
  for (const script of ["db-backup.mjs", "db-restore.mjs"]) {
    const refused = run(script, ["--db-url-env", "POSADA_VERIFY_REMOTE_URL"], remoteEnv);
    check(refused.status !== 0, `${script} rechaza un destino no local sin --allow-remote`);
    check(!refused.output.includes(secret), `${script} no imprime la contraseña del destino`);
  }

  step("Datos ficticios: demo:reset y reservas nuevas");
  mustRun("demo-reset.mjs");
  const reception = await signedIn(USERS.reception);
  const created: { id: string; code: string; guest: string }[] = [];
  const guests = ["Respaldo Ficticio Uno", "Respaldo Ficticio Dos", "Respaldo Ficticio Tres"];
  for (const [i, guest] of guests.entries()) {
    const arrival = futureNight(reception.actor, 30 + i * 5);
    const result = await reception.service.createReservation({
      idempotencyKey: newKey("backup"),
      source: "phone",
      notes: "Reserva ficticia para prueba de respaldo",
      guest: { fullName: guest, email: `respaldo${i + 1}@example.test` },
      items: [stay(i === 1 ? TYPES.family : TYPES.standard, arrival, addDays(arrival, 2 + i))],
    });
    if (result.status !== "ok") throw new Error(`No se creó la reserva: ${JSON.stringify(result)}`);
    created.push({ id: result.data.reservationId, code: result.data.code, guest });
  }
  const cancelTarget = await reception.service.getReservation(created[2]!.id);
  if (cancelTarget.status !== "ok" || !reception.service.cancelReservation) {
    throw new Error("No se pudo leer la reserva a cancelar.");
  }
  const cancelled = await reception.service.cancelReservation({
    reservationId: cancelTarget.data.id,
    expectedRevision: cancelTarget.data.revision,
    idempotencyKey: newKey("backup-cancel"),
    reason: "Cancelación ficticia antes del respaldo",
  });
  check(
    cancelled.status === "ok",
    "3 reservas creadas y 1 cancelada mediante el módulo de reservas",
  );

  step("Respaldo");
  const db = adminDb();
  const backupOutput = mustRun("db-backup.mjs");
  const backupDir = backupOutput.match(/BACKUP_DIR=(.+)/)?.[1]?.trim();
  check(backupDir, `respaldo creado en ${backupDir}`);
  const manifest = JSON.parse(readFileSync(resolve(backupDir, "manifest.json"), "utf8")) as {
    tables: Record<string, number>;
  };
  const tables = Object.keys(manifest.tables).sort();
  const before = await fingerprint(db, tables);
  check(
    manifest.tables["public.reservations"] === created.length,
    `el manifiesto registra ${created.length} reservas`,
  );
  check(
    tables.every((t) => Number(before[t]!.split(":")[0]) === manifest.tables[t]),
    `conteos del manifiesto = conteos de la base en ${tables.length} tablas`,
  );
  const dataSql = readFileSync(resolve(backupDir, "data.sql"), "utf8");
  check(
    !/^COPY "auth"\."(sessions|refresh_tokens|one_time_tokens)"/m.test(dataSql),
    "filas de sesiones, refresh tokens y tokens de un uso excluidas",
  );

  step("Reinicio: los datos creados desaparecen");
  await db.end();
  mustRun("demo-reset.mjs");
  const resetDb = adminDb();
  const afterReset = await fingerprint(resetDb, tables);
  check(
    afterReset["public.reservations"]!.startsWith("0:"),
    "public.reservations vacía tras el reinicio",
  );
  check(
    tables.some((t) => afterReset[t] !== before[t]),
    "la base reiniciada difiere del respaldo",
  );
  await resetDb.end();

  step("Restauración");
  const restoreOutput = mustRun("db-restore.mjs", ["--from", backupDir]);
  console.log(`  ${restoreOutput.match(/Restauración verificada[^\n]*/)?.[0] ?? ""}`);
  const restoredDb = adminDb();
  const after = await fingerprint(restoredDb, tables);
  const differing = tables.filter((t) => after[t] !== before[t]);
  check(differing.length === 0, `huella idéntica (filas + md5) en ${tables.length} tablas`);
  await restoredDb.end();

  step("La aplicación usa los datos restaurados");
  const again = await signedIn(USERS.reception);
  for (const r of created) {
    const detail = await again.service.getReservation(r.id);
    check(
      detail.status === "ok" &&
        detail.data.code === r.code &&
        detail.data.guest.fullName === r.guest,
      `${r.code} legible por recepción (${r.guest})`,
    );
  }
  const arrival = futureNight(again.actor, 60);
  const fresh = await again.service.createReservation({
    idempotencyKey: newKey("after-restore"),
    source: "phone",
    guest: { fullName: "Posterior Ficticio", email: "posterior@example.test" },
    items: [stay(TYPES.standard, arrival, addDays(arrival, 1))],
  });
  check(
    fresh.status === "ok" && !created.some((r) => r.code === fresh.data.code),
    `nueva reserva tras restaurar con código nuevo (${fresh.status === "ok" ? fresh.data.code : "-"})`,
  );

  console.log(`\nIda y vuelta verificada en ${((Date.now() - started) / 1000).toFixed(1)} s.`);
  console.log("La base del slot queda con los datos restaurados más la reserva posterior.");
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
