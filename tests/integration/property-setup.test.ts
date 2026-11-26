// P19 / A20 + A17: a second fictional property is configured through the owner functions,
// staff are provisioned and revoked, and reception cannot reach any configuration path.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProperty, createPropertyConfigService } from "@/modules/property";
import { getActor } from "@/modules/access";
import { addDays } from "@/contracts/dates";
import { createReservationService } from "@/modules/reservations";
import {
  adminDb,
  anonClient,
  clearReservations,
  futureNight,
  LAGO,
  newKey,
  ROOMS,
  signedIn,
  stay,
  TYPES,
  USERS,
  VOLCAN,
} from "./helpers";

const db = adminDb();
const SLUG = `prueba-setup-${Date.now().toString(36)}`;
const STAFF_EMAIL = `recepcion-${SLUG}@ejemplo.test`;
const STAFF_PASSWORD = "Clave-Ficticia-2026";

async function cleanup() {
  const { rows } = await db.query<{ id: string }>(
    "select id from public.properties where slug like 'prueba-setup-%'",
  );
  for (const { id } of rows) {
    for (const table of [
      "audit_events",
      "rooms",
      "room_types",
      "finance_currencies",
      "channel_accounts",
      "assistant_settings",
      "memberships",
    ]) {
      await db.query(`delete from public.${table} where property_id = $1`, [id]);
    }
    await db.query("delete from public.properties where id = $1", [id]);
  }
  await db.query("delete from auth.users where email like 'recepcion-prueba-setup-%'");
}

beforeAll(cleanup);
afterAll(async () => {
  await cleanup();
  await db.end();
});

describe("owner configures a second fictional property", () => {
  it("creates, configures and isolates the new property; reception is denied everywhere", async () => {
    const owner = await signedIn(USERS.owner);
    const reception = await signedIn(USERS.reception);

    // Reception cannot create properties (no property.configure anywhere).
    const deniedCreate = await createProperty(reception.client, {
      slug: `${SLUG}-x`,
      name: "No debe existir",
      timezone: "America/Costa_Rica",
      defaultCurrency: "USD",
      scale: 2,
      checkInTime: "14:00",
      checkOutTime: "11:00",
      ownerDisplayName: "Recepción",
      isFixture: true,
    });
    expect(deniedCreate).toMatchObject({ status: "denied", code: "permission_denied" });

    const invalid = await createProperty(owner.client, {
      slug: "Mayúsculas no",
      name: "x",
      timezone: "America/Costa_Rica",
      defaultCurrency: "USD",
      scale: 2,
      checkInTime: "14:00",
      checkOutTime: "11:00",
      ownerDisplayName: "Ana",
      isFixture: true,
    });
    expect(invalid).toMatchObject({ status: "validation", code: "slug_invalid", field: "slug" });

    const created = await createProperty(owner.client, {
      slug: SLUG,
      name: "Cabinas Ficticias del Río",
      timezone: "America/Panama",
      defaultCurrency: "PAB",
      scale: 2,
      checkInTime: "14:00",
      checkOutTime: "10:30",
      ownerDisplayName: "Ana (Río)",
      isFixture: true,
    });
    expect(created.status).toBe("ok");
    if (created.status !== "ok") throw new Error("no se creó");
    const propertyId = created.data.propertyId;

    const ownerHere = await getActor(owner.client, propertyId);
    if (ownerHere.status !== "ok") throw new Error("sin actor en la nueva propiedad");
    expect(ownerHere.data.role).toBe("owner");
    expect(ownerHere.data.property).toMatchObject({
      timezone: "America/Panama",
      defaultCurrency: "PAB",
    });
    const config = createPropertyConfigService(owner.client, ownerHere.data);

    expect((await config.getProfile())?.checkOutTime).toBe("10:30");
    expect(await config.listCurrencies()).toEqual([{ currency: "PAB", scale: 2 }]);
    expect((await config.setCurrency({ currency: "usd", scale: "2" })).status).toBe("ok");
    expect(
      await config.updateProfile({
        name: "Cabinas Ficticias del Río",
        timezone: "America/Panama",
        defaultCurrency: "USD",
        checkInTime: "15:00",
        checkOutTime: "11:00",
      }),
    ).toMatchObject({ status: "ok" });
    expect(await config.removeCurrency("USD")).toMatchObject({ code: "currency_is_default" });
    expect((await config.removeCurrency("PAB")).status).toBe("ok");

    const type = await config.saveRoomType({
      code: "dob",
      name: "Doble ficticia",
      maxOccupancy: 2,
    });
    expect(type.status).toBe("ok");
    if (type.status !== "ok") throw new Error("sin tipo");
    const typeId = type.data.id!;
    expect(
      await config.saveRoomType({ code: "DOB", name: "Duplicado", maxOccupancy: 2 }),
    ).toMatchObject({ code: "room_type_code_taken" });
    const r1 = await config.saveRoom({ roomTypeId: typeId, code: "R1", name: "Río 1" });
    const r2 = await config.saveRoom({ roomTypeId: typeId, code: "R2", name: "Río 2" });
    expect([r1.status, r2.status]).toEqual(["ok", "ok"]);
    expect(
      await config.saveRoomType({
        id: typeId,
        code: "DOB",
        name: "Doble",
        maxOccupancy: 2,
        active: false,
      }),
    ).toMatchObject({ code: "room_type_has_active_rooms" });
    const types = await config.listRoomTypes();
    expect(types?.[0]?.rooms.map((r) => r.code)).toEqual(["R1", "R2"]);

    // Hotel facts for the assistant (upsert by key, removal).
    expect(
      (
        await config.saveHotelFact(
          { topic: "parking", label: "Parqueo", es: "Parqueo ficticio gratis." },
          new Set(),
        )
      ).status,
    ).toBe("ok");
    const facts = await config.listHotelFacts();
    expect(facts).toEqual([
      { key: "parqueo", topic: "parking", label: "Parqueo", es: "Parqueo ficticio gratis." },
    ]);
    expect(
      (
        await config.saveHotelFact(
          { key: "parqueo", topic: "parking", label: "Parqueo", es: "Cambiado." },
          new Set(),
        )
      ).status,
    ).toBe("ok");
    expect((await config.listHotelFacts())?.[0]?.es).toBe("Cambiado.");

    // Channel account: non-secret fields only, one enabled per channel.
    expect(
      await config.saveChannelAccount({
        channel: "email",
        provider: "email",
        accountRef: `${SLUG}-correo`,
      }),
    ).toMatchObject({ code: "address_required" });
    // OTA accounts belong to the P14 /canales settings (ota_account_configure), not here.
    const ota = await owner.client.rpc("property_configure", {
      p_property_id: propertyId,
      p_action: "save_channel_account",
      p_payload: { channel: "booking", provider: "booking", account_ref: "hotel-1" },
    });
    expect(ota.error?.details).toBe("channel_managed_by_ota");
    const account = await config.saveChannelAccount({
      channel: "email",
      provider: "email",
      accountRef: `${SLUG}-correo`,
      address: "reservas@rio-ficticio.test",
    });
    expect(account.status).toBe("ok");
    expect(
      await config.saveChannelAccount({
        channel: "email",
        provider: "email",
        accountRef: `${SLUG}-otro`,
        address: "otro@rio-ficticio.test",
      }),
    ).toMatchObject({ code: "channel_already_enabled" });
    const { rows: accountCols } = await db.query(
      "select column_name from information_schema.columns where table_name='channel_accounts' and table_schema='public'",
    );
    expect(accountCols.map((c) => c.column_name)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/secret|token|password/)]),
    );

    // Volcán reception sees nothing of the new property and cannot configure Volcán either.
    const receptionConfig = createPropertyConfigService(reception.client, reception.actor);
    expect(
      await receptionConfig.saveRoomType({ code: "HACK", name: "No", maxOccupancy: 2 }),
    ).toMatchObject({ status: "denied" });
    expect(
      await receptionConfig.saveChannelAccount({
        channel: "whatsapp",
        provider: "whatsapp",
        accountRef: "999",
      }),
    ).toMatchObject({ status: "denied" });
    expect(await receptionConfig.listStaff()).toMatchObject({ status: "denied" });
    const direct = await reception.client
      .from("channel_accounts")
      .insert({ property_id: VOLCAN, channel: "whatsapp", provider: "whatsapp", account_ref: "1" });
    expect(direct.error).not.toBeNull();
    const peek = await reception.client.from("rooms").select("id").eq("property_id", propertyId);
    expect(peek.data).toEqual([]);
    const forged = await reception.client.rpc("property_configure", {
      p_property_id: propertyId,
      p_action: "save_room_type",
      p_payload: { code: "X", name: "X", max_occupancy: "2" },
    });
    expect(forged.error?.code).toBe("PT403");

    // The audit trail records every configuration change.
    const { rows: audits } = await db.query<{ action: string }>(
      "select action from public.audit_events where property_id=$1 order by id",
      [propertyId],
    );
    expect(audits.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        "property.created",
        "property.currency_set",
        "property.room_type_saved",
        "property.room_saved",
        "property.save_hotel_fact",
        "property.channel_account_saved",
      ]),
    );

    // Staff provisioning, login, isolation, and revocation.
    const config2 = createPropertyConfigService(owner.client, ownerHere.data);
    expect(
      await config2.provisionStaff({
        email: STAFF_EMAIL,
        role: "reception",
        displayName: "Recepción Río",
      }),
    ).toMatchObject({ code: "password_invalid" });
    const provisioned = await config2.provisionStaff({
      email: STAFF_EMAIL,
      role: "reception",
      displayName: "Recepción Río",
      password: STAFF_PASSWORD,
    });
    expect(provisioned).toMatchObject({ status: "ok", data: { loginCreated: true } });
    if (provisioned.status !== "ok") throw new Error("sin acceso");

    const staffClient = anonClient();
    const login = await staffClient.auth.signInWithPassword({
      email: STAFF_EMAIL,
      password: STAFF_PASSWORD,
    });
    expect(login.error).toBeNull();
    const staffActor = await getActor(staffClient);
    expect(staffActor.status).toBe("ok");
    if (staffActor.status !== "ok") throw new Error("sin actor");
    expect(staffActor.data.property.id).toBe(propertyId);
    expect(staffActor.data.role).toBe("reception");
    const visible = await staffClient.from("properties").select("id");
    expect(visible.data?.map((p) => p.id)).toEqual([propertyId]);
    const otherRooms = await staffClient
      .from("rooms")
      .select("id")
      .in("property_id", [VOLCAN, LAGO]);
    expect(otherRooms.data).toEqual([]);

    // Owner cannot revoke themself; attaching an existing user never changes its password.
    const staffList = await config2.listStaff();
    if (staffList.status !== "ok") throw new Error("sin lista");
    const self = staffList.data.find((m) => m.userId === ownerHere.data.userId)!;
    expect(await config2.deactivateStaff(self.membershipId)).toMatchObject({
      code: "self_change_forbidden",
    });
    const attach = await config2.provisionStaff({
      email: USERS.reception,
      role: "reception",
      displayName: "Luis (Río)",
      password: "Otra-Clave-Distinta-1",
    });
    expect(attach).toMatchObject({ status: "ok", data: { loginCreated: false } });
    const stillWorks = anonClient();
    expect(
      (
        await stillWorks.auth.signInWithPassword({
          email: USERS.reception,
          password: "Demo-Posada-2026",
        })
      ).error,
    ).toBeNull();

    const revoked = await config2.deactivateStaff(provisioned.data.membershipId);
    expect(revoked.status).toBe("ok");
    // Retained session: no property, no rooms, no actor.
    expect((await staffClient.from("properties").select("id")).data).toEqual([]);
    expect((await staffClient.from("rooms").select("id")).data).toEqual([]);
    expect(await getActor(staffClient)).toMatchObject({
      status: "denied",
      code: "permission_denied",
    });
    const { rows: revokedAudit } = await db.query(
      "select 1 from public.audit_events where property_id=$1 and action='membership.revoked'",
      [propertyId],
    );
    expect(revokedAudit).toHaveLength(1);

    await Promise.all(
      [owner.client, reception.client, staffClient, stillWorks].map((c) => c.auth.signOut()),
    );
  });

  it("refuses to deactivate a room that has a future assignment", async () => {
    const owner = await signedIn(USERS.owner);
    const actor = await getActor(owner.client, VOLCAN);
    if (actor.status !== "ok") throw new Error("sin actor Volcán");
    const config = createPropertyConfigService(owner.client, actor.data);
    const service = createReservationService(owner.client, actor.data);
    await clearReservations(db);
    try {
      const arrival = futureNight(actor.data, 900);
      const booked = await service.createReservation({
        idempotencyKey: newKey("setup-room-assigned"),
        guest: { fullName: "Huésped ficticio de control" },
        items: [stay(TYPES.standard, arrival, addDays(arrival, 2), { roomId: ROOMS.std101 })],
      });
      expect(booked.status).toBe("ok");
      const deactivate = await config.saveRoom({
        id: ROOMS.std101,
        roomTypeId: TYPES.standard,
        code: "101",
        name: "Estándar 101",
        active: false,
      });
      expect(deactivate).toMatchObject({ status: "conflict", code: "room_unavailable" });
      const { rows } = await db.query("select active from public.rooms where id=$1", [
        ROOMS.std101,
      ]);
      expect(rows[0].active).toBe(true);
    } finally {
      await clearReservations(db);
      await owner.client.auth.signOut();
    }
  });
});
