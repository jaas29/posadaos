// Shared runtime construction for the process worker and the online batch.
import { createPostgresChannelRepository, type SqlPool } from "@/modules/channels";
import { readEmailConfig } from "@/modules/email";
import { readWhatsAppConfig } from "@/modules/whatsapp";
import { readPaymentConfig } from "@/modules/payments";
import { createChannelService } from "@/modules/channels";
import { createAiosellAdapter } from "@/modules/channels/aiosell/adapter";
import { createAiosellClient } from "@/modules/channels/aiosell/client";
import { readAiosellConfig } from "@/modules/channels/aiosell/config";
import { createAiosellSync } from "@/modules/channels/aiosell/sync";
import {
  OTA_PROVIDERS,
  createOtaConnector,
  createOtaSync,
  readOtaRuntime,
  type OtaConnector,
} from "@/modules/channels/ota";
import {
  createNestizAdapter,
  createNestizClient,
  createNestizSync,
  readNestizConfig,
} from "@/modules/channels/nestiz";
import { workerWiring } from "./wiring";

export function createWorkerRuntime(pool: SqlPool) {
  const repository = createPostgresChannelRepository(pool);
  // P14/P15: only a configured runtime (local fake server) yields a connector; without access
  // every OTA outbound job parks as provider_unconfigured.
  const otaConnectors = OTA_PROVIDERS.map((p) => createOtaConnector(readOtaRuntime(p))).filter(
    (c): c is OtaConnector => c !== null,
  );
  // Nestiz: TEST MODE ONLY (simulated OTAs). Any other mode/key resolves to unconfigured.
  const nestizConfig = readNestizConfig();
  const nestizClient =
    nestizConfig.state === "configured"
      ? createNestizClient({ baseUrl: nestizConfig.baseUrl, apiKey: nestizConfig.apiKey })
      : null;
  const aiosellConfig = readAiosellConfig();
  const aiosellClient =
    aiosellConfig.state === "configured" ? createAiosellClient(aiosellConfig) : null;
  const wiring = workerWiring({
    email: readEmailConfig(),
    whatsapp: readWhatsAppConfig(),
    payments: readPaymentConfig(),
    sql: pool,
    otaConnectors,
    nestizAdapter: nestizClient ? createNestizAdapter({ client: nestizClient, sql: pool }) : null,
    aiosellAdapter: aiosellClient ? createAiosellAdapter(aiosellClient, pool) : null,
  });

  function createSync() {
    const channels = createChannelService({ repository });
    return {
      otaSync: createOtaSync({
        sql: pool,
        channels,
        connectors: Object.fromEntries(otaConnectors.map((c) => [c.provider, c])),
      }),
      nestizSync:
        nestizClient && nestizConfig.state === "configured"
          ? createNestizSync({
              sql: pool,
              channels,
              client: nestizClient,
              accountRef: nestizConfig.accountRef,
            })
          : null,
      aiosellSync: aiosellClient ? createAiosellSync(pool, channels, aiosellClient) : null,
    };
  }

  return {
    repository,
    wiring,
    createSync,
    planAri: !!(aiosellClient || nestizClient || otaConnectors.length),
  };
}
