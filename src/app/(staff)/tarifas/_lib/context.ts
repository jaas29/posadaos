import "server-only";
import { cache } from "react";
import { addDays, localToday } from "@/contracts/dates";
import type { Actor } from "@/contracts/access";
import { checkLocalSelling } from "@/modules/cloudbeds/source";
import { listRoomTypes } from "@/modules/property";
import {
  createDatabaseRateRepository,
  createFixtureRateRepository,
  createRateService,
  createUnavailableRateRepository,
  ratesSchemaAvailable,
  type RateRepository,
  type RoomTypeCapacity,
} from "@/modules/rates";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import { createUserClient } from "@/platform/supabase/server";
import { requireStaff } from "../../staff-context";

// Store selection, in order:
// 1. fixture — opt-in (POSADA_RATES_FIXTURE=1), local mode only, is_fixture property only.
//    Server memory: fictional, unpersisted, reset on restart.
// 2. database — when the canonical P05 schema is present.
// 3. unavailable — explicit pending outcome; never fabricated or zero prices.
const globalStores = globalThis as unknown as {
  __posadaRateFixtures?: Map<string, RateRepository>;
};

export function fixtureModeAllowed(actor: Actor): boolean {
  return (
    process.env.POSADA_RATES_FIXTURE === "1" &&
    (process.env.POSADA_ENV_MODE ?? "local") === "local" &&
    actor.property.isFixture
  );
}

async function selectRepository(
  client: AppSupabaseClient,
  actor: Actor,
  roomTypes: RoomTypeCapacity[],
): Promise<RateRepository> {
  if (!fixtureModeAllowed(actor)) {
    const schema = await ratesSchemaAvailable(client);
    return schema.status === "ok" && schema.data
      ? createDatabaseRateRepository(client, { propertyIsFixture: actor.property.isFixture })
      : createUnavailableRateRepository();
  }
  const stores = (globalStores.__posadaRateFixtures ??= new Map());
  let store = stores.get(actor.property.id);
  if (!store) {
    store = createFixtureRateRepository({
      propertyId: actor.property.id,
      currency: actor.property.defaultCurrency,
      roomTypes,
      from: addDays(localToday(actor.property.timezone), -7),
      nights: 120,
    });
    stores.set(actor.property.id, store);
  }
  return store;
}

export const getRateContext = cache(async () => {
  const { actor } = await requireStaff();
  const client = await createUserClient();
  const roomTypes = (await listRoomTypes(client, actor.property.id)).map(
    ({ id, name, maxOccupancy }) => ({ id, name, maxOccupancy }),
  );
  const selectedRepository = await selectRepository(client, actor, roomTypes);
  // The local fixture selection is still subject to the property's current selling authority.
  // Keep standalone in-memory fixture repositories pure for unit tests.
  const repository: RateRepository = {
    ...selectedRepository,
    checkSelling: (propertyId) => checkLocalSelling(client, propertyId),
  };
  return { actor, roomTypes, service: createRateService({ repository, actor, roomTypes }) };
});
