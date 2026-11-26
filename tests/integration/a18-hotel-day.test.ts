// A18: one connected fictional hotel day, public business interfaces only.
// The only clock fixture replaces private.local_today for VOLCAN during checkout,
// then restores its exact definition in finally. No stay dates/invariants are rewritten.
import { afterAll, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { addDays, localToday } from "@/contracts/dates";
import type { OperationResult } from "@/contracts/result";
import { createImportService } from "@/modules/migration";
import { createFinanceService } from "@/modules/finance";
import { createGuestService, createStayService, type StayResult } from "@/modules/reservations";
import { createOperationsService } from "@/modules/operations";
import { createExperienceService } from "@/modules/experiences";
import { createMessagingService } from "@/modules/messaging";
import { readEmailConfig } from "@/modules/email";
import { createReportingService } from "@/modules/reporting";
import { createDatabaseRateRepository, createRateService } from "@/modules/rates";
import { createPostgresChannelRepository, createStaticProviderRegistry } from "@/modules/channels";
import {
  createPaymentService,
  createSimulatedProvider,
  loadAttempt,
  completeCheckoutCreation,
  verifyAttempt,
  verifyRefund,
  type PaymentConfig,
} from "@/modules/payments";
import { createChannelWorker } from "@/workers/channel-worker";
import { workerWiring } from "@/workers/wiring";
import { startFakeBooking, type FakeBookingReservation } from "../fixtures/ota/booking-fake";
import { standardRows, workbookFromRows, toSourceDate } from "../fixtures/cloudbeds-xlsx";
import {
  adminDb,
  clearReservations,
  newKey,
  ROOMS,
  signedIn,
  stay,
  TYPES,
  USERS,
  VOLCAN,
} from "./helpers";
import { harness, reservationByExternal } from "./ota-support";

const db = adminDb();
afterAll(async () => {
  await db.query("truncate public.room_readiness_records");
  await db.end();
});
function ok<T>(r: OperationResult<T> | StayResult<T>): T {
  expect(r.status, JSON.stringify(r)).toBe("ok");
  if (r.status !== "ok") throw Error(JSON.stringify(r));
  return r.data;
}

it("A18 import → history → preparation → stay → tour/transfer → local send → simulated reconciliation → checkout/clean/report, with refund and OTA modification", async () => {
  await clearReservations(db);
  await db.query(
    "truncate public.channel_jobs, public.operations_tasks, public.room_readiness_records, public.finance_requests, public.import_batches restart identity cascade",
  );
  const owner = await signedIn(USERS.owner);
  const reception = await signedIn(USERS.reception);
  const other = await signedIn(USERS.otherReception);
  const today = localToday(owner.actor.property.timezone);
  const tomorrow = addDays(today, 1);
  const finance = createFinanceService(owner.client, owner.actor);
  const ops = createOperationsService(reception.client, reception.actor, reception.service);
  const stays = createStayService(
    reception.client,
    reception.actor,
    createFinanceService(reception.client, reception.actor),
  );
  const imports = createImportService(owner.client, owner.actor);
  const sourceId = newKey("A18-import");
  const row = {
    ...standardRows(today, "A18-")[0]!,
    id: sourceId,
    departure: toSourceDate(tomorrow),
    nights: "1",
  };
  const options = { currency: "USD", categoryMap: {} };
  const staged = ok(await imports.stage("A18-ficticio.xlsx", workbookFromRows([row])));
  const preview = ok(await imports.preview(staged.token, options));
  expect(preview.plan.counts.new).toBe(1);
  const applied = ok(await imports.apply(staged.token, options, newKey("A18-apply")));
  expect(applied).toMatchObject({ created: 1, summariesRecorded: 1, quarantined: 0 });
  const candidates = ok(await imports.listReconcileCandidates());
  const summary = candidates.find((c) => c.sourceReference === sourceId)!;
  expect(summary).toBeDefined();
  const reservationId = summary.reservationId;
  let reservation = ok(await reception.service.getReservation(reservationId));
  expect(
    (
      await db.query("select source_reference from public.reservations where id=$1", [
        reservationId,
      ])
    ).rows[0].source_reference,
  ).toBe(sourceId);
  const guest = ok(
    await createGuestService(reception.client, reception.actor).getGuest(reservation.guest.id),
  );
  expect(guest.stays).toEqual(expect.arrayContaining([expect.objectContaining({ reservationId })]));
  expect((await other.service.getReservation(reservationId)).status).toBe("not_found");
  // Source paid=100 is history, never another payment. Only the confirmed 140 balance is posted.
  expect((await db.query("select count(*)::int n from public.financial_entries")).rows[0].n).toBe(
    0,
  );
  const reconciled = ok(
    await finance.reconcileImportSummary({
      summaryId: summary.id,
      confirmedCurrency: "USD",
      openingAmountMinor: "14000",
      confirmReportedBalance: true,
      reason: "A18: saldo reportado ficticio revisado, no reconstrucción de transacciones",
      idempotencyKey: newKey("A18-opening"),
    }),
  );
  const folioId = reconciled.folioId;
  async function getFolio(id: string) {
    const row = (await db.query("select reservation_id from public.folios where id=$1", [id]))
      .rows[0];
    const view = ok(await finance.getReservationFinance(row.reservation_id));
    return view.folios.find((f) => f.folioId === id)!;
  }
  const changed = ok(
    await imports.stage("A18-modificado.xlsx", workbookFromRows([{ ...row, adults: "1" }])),
  );
  // A newer export updates the imported reservation (Cloudbeds prevails); nothing is duplicated.
  const updated = ok(await imports.apply(changed.token, options, newKey("A18-changed")));
  expect(updated).toMatchObject({ created: 0, updated: 1, quarantined: 0 });
  reservation = ok(await reception.service.getReservation(reservationId));
  expect(reservation.items[0]!.adults).toBe(1);

  const item = reservation.items[0]!;
  ok(
    await reception.service.assignReservation({
      reservationId,
      stayItemId: item.id,
      expectedRevision: reservation.revision,
      idempotencyKey: newKey("A18-assign"),
      reason: "A18 asignación revisada",
      segments: [{ roomId: ROOMS.std101, arrival: today, departure: tomorrow }],
    }),
  );
  ok(
    await ops.recordRoomReadiness({
      roomId: ROOMS.std101,
      state: "dirty",
      reason: "A18 preparación requerida",
      idempotencyKey: newKey("A18-dirty"),
    }),
  );
  const prep = ok(
    await ops.createTask({
      roomId: ROOMS.std101,
      kind: "cleaning",
      title: "A18 preparar llegada",
      dueDate: today,
      idempotencyKey: newKey("A18-prep"),
    }),
  );
  ok(
    await ops.updateTask({
      action: "start",
      taskId: prep.taskId,
      expectedRevision: prep.revision,
      idempotencyKey: newKey("A18-prep-start"),
    }),
  );
  const done = ok(
    await ops.updateTask({
      action: "complete",
      taskId: prep.taskId,
      expectedRevision: 2,
      idempotencyKey: newKey("A18-prep-done"),
    }),
  );
  expect(done.status).toBe("done");
  ok(
    await ops.recordRoomReadiness({
      roomId: ROOMS.std101,
      state: "clean",
      taskId: prep.taskId,
      reason: "A18 recepción confirma preparación",
      idempotencyKey: newKey("A18-ready"),
    }),
  );
  expect(ok(await stays.getStayStatus(reservationId)).rooms[0]!.readiness).toBe("clean");
  reservation = ok(await reception.service.getReservation(reservationId));
  const checkedIn = ok(
    await stays.checkIn({
      reservationId,
      expectedRevision: reservation.revision,
      idempotencyKey: newKey("A18-in"),
    }),
  );
  expect(checkedIn.status).toBe("in_house");
  expect(
    (
      await stays.checkIn({
        reservationId,
        expectedRevision: reservation.revision,
        idempotencyKey: newKey("A18-stale-in"),
      })
    ).status,
  ).not.toBe("ok");
  const experiences = createExperienceService(reception.client, reception.actor, {
    finance: createFinanceService(reception.client, reception.actor),
    reservations: reception.service,
  });
  const experienceIds: string[] = [];
  for (const itemId of [
    "51000000-0000-4000-8000-000000000001",
    "51000000-0000-4000-8000-000000000004",
  ]) {
    const request = ok(
      await experiences.request({
        reservationId,
        itemId,
        serviceDate: today,
        startTime: "15:00",
        pax: 2,
        idempotencyKey: newKey("A18-experience"),
      }),
    );
    const confirmed = ok(
      await experiences.confirm({
        bookingId: request.bookingId,
        expectedRevision: request.revision,
        supplierReference: "A18-FAKE-SUPPLIER",
        idempotencyKey: newKey("A18-confirm"),
      }),
    );
    expect(confirmed.charge.state).toBe("posted");
    expect(ok(await experiences.postCharge(request.bookingId)).replayed).toBe(true);
    experienceIds.push(request.bookingId);
  }
  expect((await getFolio(folioId)).balanceMinor).toBe("45000");

  const email = readEmailConfig(process.env);
  if (email.state !== "configured" || email.mode !== "local")
    throw Error("A18 requires local SMTP only");
  const messages = createMessagingService(reception.client, reception.actor, {
    guests: createGuestService(reception.client, reception.actor),
    emailDispatch: { accountRef: email.accountRef, mode: "local" },
  });
  const thread = ok(
    await messages.createThread({
      channel: "email",
      guestId: guest.id,
      reservationId,
      subject: "A18 SOLO FICTICIO",
      idempotencyKey: newKey("A18-thread"),
    }),
  );
  const draft = ok(
    await messages.saveDraft({
      threadId: thread.threadId,
      body: "Mensaje A18 ficticio aprobado explícitamente por recepción.",
      idempotencyKey: newKey("A18-draft"),
    }),
  );
  const beforeSend = (
    await db.query(
      "select count(*)::int n from public.messages where direction='outbound' and thread_id=$1",
      [thread.threadId],
    )
  ).rows[0].n;
  expect(beforeSend).toBe(0);
  const sent = await messages.sendAsUser({
    draftId: draft.draftId,
    expectedRevision: draft.revision,
    idempotencyKey: newKey("A18-send"),
  });
  expect(sent.status).toBe("queued");
  const wiring = workerWiring({ email, sql: db });
  const mailWorker = createChannelWorker({
    workerId: "A18-local-mail",
    repository: createPostgresChannelRepository(db),
    providers: wiring.providers,
    inboundHandlers: wiring.inboundHandlers,
  });
  expect((await mailWorker.runOnce()).status).toBe("ok");
  const message = (
    await db.query(
      "select id, delivery_state, channel_job_id from public.messages where thread_id=$1 and direction='outbound'",
      [thread.threadId],
    )
  ).rows;
  expect(message).toHaveLength(1);
  expect(message[0].delivery_state).toBe("sent");
  const catcher = process.env.POSADA_MAIL_CATCHER_URL!;
  expect(["127.0.0.1", "localhost"]).toContain(new URL(catcher).hostname);
  const caught = (await (await fetch(`${catcher}/api/v1/messages?limit=200`)).json()) as {
    messages: { Subject: string }[];
  };
  expect(caught.messages.some((m) => m.Subject.includes("A18 SOLO FICTICIO"))).toBe(true);

  const config: Extract<PaymentConfig, { state: "configured" }> = {
    state: "configured",
    provider: "simulado",
    mode: "test",
    accountRef: "demo-volcan-pagos-prueba",
    webhookSecret: "A18-fake-secret".padEnd(48, "x"),
    webhookUrl: "http://127.0.0.1:9/unused",
    checkoutTtlMinutes: 60,
  };
  const processor = createSimulatedProvider({
    sql: db,
    config,
    faults: { suppressWebhooks: true },
  });
  const payments = createPaymentService(owner.client, owner.actor);
  async function collect(targetFolio: string, amountMinor: string) {
    const created = ok(
      await payments.createAttempt({
        folioId: targetFolio,
        amountMinor,
        currency: "USD",
        description: "A18 cobro SIMULADO",
        provider: "simulado",
        accountRef: config.accountRef,
        mode: "test",
        idempotencyKey: newKey("A18-pay"),
      }),
    );
    const a = (await loadAttempt(db, created.attemptId, VOLCAN))!;
    expect((await completeCheckoutCreation(db, processor, a)).status).toBe("ok");
    const opened = (await loadAttempt(db, created.attemptId, VOLCAN))!;
    expect(
      (await processor.completeHostedCheckout(opened.checkoutReference!, "approve")).status,
    ).toBe("done");
    // No webhook arrived: do not infer payment from the hosted redirect.
    expect(
      (await getFolio(targetFolio)).entries.filter((e) => e.source === "processor"),
    ).toHaveLength(0);
    expect(await verifyAttempt(db, processor, opened, owner.actor.userId)).toMatchObject({
      status: "ok",
      state: "paid",
      applied: 1,
    });
    expect(await verifyAttempt(db, processor, opened, owner.actor.userId)).toMatchObject({
      status: "ok",
      applied: 0,
    });
    return created.attemptId;
  }
  const attemptId = await collect(folioId, "45000");
  expect((await getFolio(folioId)).balanceMinor).toBe("0");

  // Cancellation is separate from refund. Charge reversal is a separate reviewed owner action.
  const exception = ok(
    await reception.service.createReservation({
      source: "phone",
      guest: { fullName: "Excepción A18 Ficticia" },
      items: [stay(TYPES.family, addDays(today, 10), addDays(today, 11))],
      idempotencyKey: newKey("A18-exception"),
    }),
  );
  const exceptionFolio = ok(
    await finance.openFolio({
      reservationId: exception.reservationId,
      currency: "USD",
      idempotencyKey: newKey("A18-exception-folio"),
    }),
  );
  const charge = ok(
    await finance.postEntry({
      folioId: exceptionFolio.folioId,
      kind: "charge",
      currency: "USD",
      amountMinor: "10000",
      description: "A18 cargo ficticio",
      reason: "A18",
      idempotencyKey: newKey("A18-exception-charge"),
    }),
  );
  const exceptionAttempt = await collect(exceptionFolio.folioId, "10000");
  const beforeCancel = ok(await reception.service.getReservation(exception.reservationId));
  ok(
    await reception.service.cancelReservation!({
      reservationId: beforeCancel.id,
      expectedRevision: beforeCancel.revision,
      reason: "A18 cancelación explícita",
      idempotencyKey: newKey("A18-cancel"),
    }),
  );
  expect(
    (await getFolio(exceptionFolio.folioId)).entries.filter((e) => e.kind === "refund"),
  ).toHaveLength(0);
  ok(
    await finance.reverseEntry({
      folioId: exceptionFolio.folioId,
      entryId: charge.entryId!,
      reason: "A18 anular cargo cancelado por decisión del propietario",
      idempotencyKey: newKey("A18-reverse"),
    }),
  );
  const refund = ok(
    await payments.requestRefund({
      attemptId: exceptionAttempt,
      amountMinor: "10000",
      reason: "A18 devolución ficticia autorizada",
      idempotencyKey: newKey("A18-refund"),
    }),
  );
  const refundWorker = createChannelWorker({
    workerId: "A18-fake-refund",
    repository: createPostgresChannelRepository(db),
    providers: createStaticProviderRegistry([
      { accountRef: config.accountRef, adapter: processor.refundAdapter },
    ]),
    inboundHandlers: {},
  });
  expect((await refundWorker.runOnce()).status).toBe("ok");
  expect(
    (await getFolio(exceptionFolio.folioId)).entries.filter((e) => e.kind === "refund"),
  ).toHaveLength(0);
  expect(await verifyRefund(db, processor, refund.refundId, owner.actor.userId)).toMatchObject({
    status: "ok",
    state: "succeeded",
    applied: true,
  });
  expect(await verifyRefund(db, processor, refund.refundId, owner.actor.userId)).toMatchObject({
    status: "ok",
    applied: false,
  });
  expect((await getFolio(exceptionFolio.folioId)).balanceMinor).toBe("0");

  const clock = (
    await db.query("select pg_get_functiondef('private.local_today(uuid)'::regprocedure) def")
  ).rows[0].def as string;
  let turnoverTaskId: string;
  try {
    // Advance property calendar only; reservation/inventory/settlement functions stay unchanged.
    await db.query(
      `create or replace function private.local_today(p_property_id uuid) returns date language sql stable security definer set search_path='' as $$ select case when p_property_id='${VOLCAN}'::uuid then '${tomorrow}'::date else (now() at time zone timezone)::date end from public.properties where id=p_property_id $$`,
    );
    const status = ok(await stays.getStayStatus(reservationId));
    expect(status.today).toBe(tomorrow);
    expect(status.settlement).toBe("settled");
    const revisions = status.folios!.map((f) => ({ folioId: f.folioId, revision: f.revision }));
    const current = ok(await reception.service.getReservation(reservationId));
    const checkedOut = ok(
      await stays.checkOut({
        reservationId,
        expectedRevision: current.revision,
        folioRevisions: revisions,
        idempotencyKey: newKey("A18-out"),
      }),
    );
    expect(checkedOut.status).toBe("checked_out");
    const turnover = ok(await stays.getStayStatus(reservationId));
    expect(turnover.turnoverNeeds).toEqual(
      expect.arrayContaining([expect.objectContaining({ roomId: ROOMS.std101, resolved: false })]),
    );
    const cleaning = ok(
      await ops.createTask({
        kind: "cleaning",
        roomId: ROOMS.std101,
        title: "A18 limpieza de salida",
        dueDate: tomorrow,
        idempotencyKey: newKey("A18-turnover"),
      }),
    );
    turnoverTaskId = cleaning.taskId;
    ok(
      await ops.updateTask({
        action: "start",
        taskId: cleaning.taskId,
        expectedRevision: 1,
        idempotencyKey: newKey("A18-clean-start"),
      }),
    );
    ok(
      await ops.updateTask({
        action: "complete",
        taskId: cleaning.taskId,
        expectedRevision: 2,
        idempotencyKey: newKey("A18-clean-done"),
      }),
    );
    ok(
      await ops.recordRoomReadiness({
        roomId: ROOMS.std101,
        state: "clean",
        taskId: cleaning.taskId,
        reason: "A18 recepción confirma limpieza de salida",
        idempotencyKey: newKey("A18-turnover-ready"),
      }),
    );
    expect(
      ok(await stays.getStayStatus(reservationId)).turnoverNeeds.every((n) => n.resolved),
    ).toBe(true);
    expect(
      ok(await ops.readRoomBoard(tomorrow)).find((r) => r.roomId === ROOMS.std101)?.readiness,
    ).toBe("clean");
  } finally {
    await db.query(clock);
  }

  // Actual fake-server external reservation modification, through durable queue and domain handler.
  const fake = await startFakeBooking();
  let externalId: string | undefined;
  let mappingId: string | undefined;
  const externalRef = newKey("A18-OTA");
  try {
    const rates = createRateService({
      actor: owner.actor,
      repository: createDatabaseRateRepository(owner.client, { propertyIsFixture: true }),
      roomTypes: [{ id: TYPES.standard, name: "Estándar", maxOccupancy: 2 }],
    });
    const plan = ok(
      await rates.configurePlan({
        code: `A18${Date.now()}`,
        name: "A18 OTA ficticia",
        currency: "USD",
        chargesStatus: "configured",
        stayLengthBasis: "arrival_night",
        charges: [],
        reason: "A18 configuración",
        idempotencyKey: newKey("A18-plan"),
      }),
    );
    const existingMap = await owner.client
      .from("ota_product_mappings")
      .select("external_room_id")
      .eq("property_id", VOLCAN)
      .eq("provider", "booking")
      .eq("room_type_id", TYPES.standard)
      .limit(1);
    expect(existingMap.error).toBeNull();
    const externalRoom = existingMap.data?.[0]?.external_room_id ?? "A18-STD";
    const mapped = await owner.client.rpc("ota_mapping_set", {
      p_property_id: VOLCAN,
      p_provider: "booking",
      p_room_type_id: TYPES.standard,
      p_rate_plan_id: plan.ratePlanId,
      p_external_room_id: externalRoom,
      p_external_rate_id: `A18-${sourceId}`,
      p_reason: "A18 mapa ficticio",
    });
    expect(mapped.error).toBeNull();
    mappingId = (mapped.data as { mapping_id: string }).mapping_id;
    const h = harness(db, "booking", { url: fake.url, token: fake.token });
    const payload = (
      state: FakeBookingReservation["status"],
      version: number,
    ): FakeBookingReservation => ({
      reservation_id: externalRef,
      status: state,
      last_modified: new Date(Date.now() + version * 1000).toISOString(),
      guest: { first_name: "OTA", last_name: "Ficticia", email: "ota@example.test" },
      rooms: [
        {
          room_id: externalRoom,
          rate_id: `A18-${sourceId}`,
          arrival_date: addDays(today, 20 + version),
          departure_date: addDays(today, 22 + version),
          number_of_adults: 2,
        },
      ],
      total_price: { amount: "240.00", currency: "USD" },
    });
    fake.queueReservation(payload("new", 0));
    await h.sync();
    await h.runWorker();
    const initial = await reservationByExternal(db, "booking", externalRef);
    expect(initial).toBeDefined();
    externalId = initial!.id;
    const modified = payload("modified", 1);
    fake.queueReservation(modified);
    await h.sync();
    await h.runWorker();
    const after = await reservationByExternal(db, "booking", externalRef);
    expect(after!.id).toBe(externalId);
    expect(after!.revision).toBe(initial!.revision + 1);
    expect(after!.items[0]!.arrival).toBe(addDays(today, 21));
    fake.queueReservation(modified);
    await h.sync();
    await h.runWorker();
    expect((await reservationByExternal(db, "booking", externalRef))!.revision).toBe(
      after!.revision,
    );
    fake.queueReservation(payload("cancelled", 2));
    await h.sync();
    await h.runWorker();
    expect((await reservationByExternal(db, "booking", externalRef))!.status).toBe("cancelled");
  } finally {
    await fake.close();
    // Fixture configuration only: remove the mapping created by this run, not shared mappings.
    if (mappingId) {
      const removed = await owner.client.rpc("ota_mapping_remove", {
        p_property_id: VOLCAN,
        p_mapping_id: mappingId,
        p_reason: "A18 retirar solo el mapeo ficticio de esta ejecución",
      });
      expect(removed.error).toBeNull();
    }
  }

  const report = ok(
    await createReportingService(owner.client, owner.actor).getMetricReport({
      from: today,
      to: addDays(today, 2),
      on: tomorrow,
    }),
  );
  expect(report.occupancy.soldRoomNights).toBe(1);
  expect(report.unpricedRoomNights).toBe(1); // Import summary is evidence, never earned room revenue.
  expect(report.cash.find((c) => c.currency === "USD")).toMatchObject({
    paymentsReceivedMinor: "55000",
    refundsMinor: "10000",
    netReceiptsMinor: "45000",
  });
  expect(report.reservations.find((r) => r.reservationId === reservationId)?.balance).toMatchObject(
    { state: "known", folios: [{ currency: "USD", amountMinor: "0" }] },
  );
  const audits = (
    await db.query(
      "select id, action, record_id from public.audit_events where property_id=$1 order by occurred_at, id",
      [VOLCAN],
    )
  ).rows;
  expect(audits.length).toBeGreaterThan(15);
  expect(audits.filter((a) => a.record_id === reservationId).map((a) => a.action)).toEqual(
    expect.arrayContaining(["reservation.check_in", "reservation.check_out"]),
  );
  expect(audits.map((a) => a.action)).toEqual(
    expect.arrayContaining([
      "finance.reconcile_import",
      "finance.processor_payment",
      "finance.processor_refund",
      "operations.room_clean",
    ]),
  );
  const history = ok(
    await createGuestService(reception.client, reception.actor).getGuest(guest.id),
  );
  expect(history.stays.find((s) => s.reservationId === reservationId)?.status).toBe("checked_out");
  const recoveryUpload = ok(await imports.stage("A18-recuperacion.xlsx", workbookFromRows([row])));
  const receipt = {
    mode: "fictional-local-only",
    date: today,
    clockAdvancedForCheckout: tomorrow,
    sourceId,
    batchId: applied.batchId,
    recoveryUploadToken: recoveryUpload.token,
    reservationId,
    guestId: guest.id,
    summaryId: summary.id,
    folioId,
    prepTaskId: prep.taskId,
    turnoverTaskId,
    experienceIds,
    threadId: thread.threadId,
    message: message[0],
    attemptId,
    exceptionReservationId: exception.reservationId,
    exceptionFolioId: exceptionFolio.folioId,
    exceptionAttempt,
    refundId: refund.refundId,
    externalRef,
    externalId,
    mappingId,
    cash: report.cash,
    soldRoomNights: report.occupancy.soldRoomNights,
    unpricedRoomNights: report.unpricedRoomNights,
    auditIds: audits.map((a) => a.id),
    auditActions: [...new Set(audits.map((a) => a.action))],
  };
  if (process.env.POSADA_A18_RECEIPT)
    writeFileSync(process.env.POSADA_A18_RECEIPT, JSON.stringify(receipt, null, 2) + "\n");
  console.log("A18 receipt", JSON.stringify(receipt));
}, 90_000);
