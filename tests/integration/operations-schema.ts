import type pg from "pg";

/**
 * Assert that the canonical migration is installed. Tests never apply proposal SQL.
 */
export async function ensureOperationsSchema(db: pg.Pool) {
  const { rows } = await db.query<{ a: boolean; b: boolean }>(
    `select to_regprocedure('public.operations_mutate(uuid,text,text,jsonb)') is not null as a,
            to_regprocedure('public.record_room_readiness(uuid,uuid,text,text,text,uuid)') is not null as b`,
  );
  if (!rows[0]?.a || !rows[0]?.b) {
    throw new Error("Falta aplicar la migración canónica P06 en la base local de pruebas.");
  }
}
