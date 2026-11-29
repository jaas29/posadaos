import { describe, expect, it } from "vitest";
import {
  closeRuntimePool,
  RuntimeConfigurationError,
  runtimeDbOptions,
  trustedChannelPool,
} from "@/platform/runtime-db";
import { localChannelPool } from "@/platform/local-db";

const hosted = {
  POSADA_ENV_MODE: "staging",
  POSADA_RUNTIME_DB_URL: "postgresql://posada_runtime:fictional-password@db.example.test/postgres",
};
describe("trusted runtime configuration", () => {
  it("does not silently reuse another valid hosted configuration", async () => {
    try {
      const pool = await trustedChannelPool(hosted);
      expect(await trustedChannelPool(hosted)).toBe(pool);
      await expect(
        trustedChannelPool({ ...hosted, POSADA_RUNTIME_DB_POOL_MAX: "2" }),
      ).rejects.toThrow("Configuración");
    } finally {
      await closeRuntimePool();
    }
  });
  it("requires verified TLS and bounded pools without exposing secrets", () => {
    expect(runtimeDbOptions(hosted)).toMatchObject({
      ssl: { rejectUnauthorized: true },
      max: 4,
      statement_timeout: 15000,
    });
    expect(runtimeDbOptions({ ...hosted, POSADA_RUNTIME_DB_POOL_MAX: "10" }).max).toBe(10);
    for (const value of ["0", "11", "NaN", "1.5"]) {
      expect(() => runtimeDbOptions({ ...hosted, POSADA_RUNTIME_DB_POOL_MAX: value })).toThrow(
        "Configuración",
      );
    }
  });
  it("pins the Supabase root CA for Supabase pooler hosts only", () => {
    const pooler = runtimeDbOptions({
      ...hosted,
      POSADA_RUNTIME_DB_URL:
        "postgresql://posada_runtime.abcdefghijklmnopqrst:fictional@aws-1-us-east-2.pooler.supabase.com:5432/postgres",
    });
    expect(pooler.ssl.rejectUnauthorized).toBe(true);
    expect(pooler.ssl).toHaveProperty("ca", expect.stringContaining("BEGIN CERTIFICATE"));
    expect(runtimeDbOptions(hosted).ssl).not.toHaveProperty("ca");
    expect(
      runtimeDbOptions({
        ...hosted,
        POSADA_RUNTIME_DB_URL: "postgresql://posada_runtime:x@db.supabase.com.evil.test/postgres",
      }).ssl,
    ).not.toHaveProperty("ca");
  });
  it("fails closed for missing, privileged, TLS override and ambiguous configuration", () => {
    for (const env of [
      {},
      { ...hosted, POSADA_ENV_MODE: "typo" },
      { ...hosted, POSADA_RUNTIME_DB_URL: "" },
      {
        ...hosted,
        POSADA_RUNTIME_DB_URL: hosted.POSADA_RUNTIME_DB_URL.replace("posada_runtime", "postgres"),
      },
      { ...hosted, POSADA_RUNTIME_DB_URL: hosted.POSADA_RUNTIME_DB_URL + "?sslmode=no-verify" },
      {
        ...hosted,
        POSADA_RUNTIME_DB_URL: hosted.POSADA_RUNTIME_DB_URL.replace("db.example.test", "127.0.0.1"),
      },
    ]) {
      expect(() => runtimeDbOptions(env)).toThrow("Configuración");
      try {
        runtimeDbOptions(env);
      } catch (e) {
        expect(String(e)).not.toContain("fictional-password");
      }
    }
  });
  it("accepts the Supabase shared-pooler username form and nothing looser", () => {
    const withUser = (user: string) => ({
      ...hosted,
      POSADA_RUNTIME_DB_URL: hosted.POSADA_RUNTIME_DB_URL.replace("posada_runtime", user),
    });
    expect(() => runtimeDbOptions(withUser("posada_runtime.abcdefghij0123456789"))).not.toThrow();
    for (const user of [
      "posada_runtime.short",
      "posada_runtime.ABCDEFGHIJ0123456789",
      "postgres.abcdefghij0123456789",
      "posada_runtime_admin",
    ]) {
      expect(() => runtimeDbOptions(withUser(user))).toThrow(RuntimeConfigurationError);
    }
  });

  it("allows explicit staging loopback rehearsal but keeps TLS and refuses it in live", () => {
    const env = {
      ...hosted,
      POSADA_RUNTIME_DB_URL: hosted.POSADA_RUNTIME_DB_URL.replace("db.example.test", "localhost"),
      POSADA_RUNTIME_LOOPBACK_TEST: "1",
    };
    expect(runtimeDbOptions(env).ssl.rejectUnauthorized).toBe(true);
    expect(() => runtimeDbOptions({ ...env, POSADA_ENV_MODE: "live" })).toThrow();
  });
  it("preserves the local-only compatibility guard", async () => {
    expect(
      await localChannelPool({
        ...hosted,
        POSADA_LOCAL_DB_URL: "postgresql://postgres:fictional@localhost/test",
      }),
    ).toBeNull();
    expect(
      await localChannelPool({
        POSADA_ENV_MODE: "local",
        POSADA_LOCAL_DB_URL: hosted.POSADA_RUNTIME_DB_URL,
      }),
    ).toBeNull();
  });
});
