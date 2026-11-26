import type pg from "pg";

/**
 * Assert that canonical P10 migrations are installed. Tests never apply proposal SQL.
 */
export async function ensureMessagingSchema(db: pg.Pool) {
  const { rows } = await db.query<{ mutation: boolean; intake: boolean }>(
    `select to_regprocedure('public.messaging_mutate(uuid,text,text,jsonb)') is not null as mutation,
            to_regprocedure('private.ingest_message_event(uuid,text,text,text,text,text,text,text,jsonb,timestamptz)')
              is not null as intake`,
  );
  if (!rows[0]?.mutation || !rows[0]?.intake) {
    throw new Error("Faltan las migraciones canónicas P10 en la base local de pruebas.");
  }
}

export async function clearMessaging(db: pg.Pool) {
  await db.query(`truncate public.message_send_attempts, public.message_drafts, public.messages,
    public.message_threads, public.messaging_requests restart identity cascade`);
}

/** Calls the proposed privileged intake seam as the database owner (no HTTP callback exists). */
export async function ingest(
  db: pg.Pool,
  event: {
    propertyId: string;
    channel: string;
    eventKey: string;
    conversationId: string;
    messageId?: string | null;
    body: string;
    senderDisplay?: string | null;
    senderAddress?: string | null;
    attachments?: unknown;
    occurredAt?: string | null;
  },
) {
  const { rows } = await db.query<{
    r: { message_id: string; thread_id: string; replayed: boolean };
  }>(`select private.ingest_message_event($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10) as r`, [
    event.propertyId,
    event.channel,
    event.eventKey,
    event.conversationId,
    event.messageId ?? null,
    event.body,
    event.senderDisplay ?? null,
    event.senderAddress ?? null,
    JSON.stringify(event.attachments ?? []),
    event.occurredAt ?? null,
  ]);
  return rows[0]!.r;
}
