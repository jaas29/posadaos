import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import { createStagingStorage, MAX_UPLOAD_BYTES } from "@/modules/migration/storage";

const property = randomUUID();
const user = randomUUID();
function client(rpc: unknown) {
  return { rpc } as AppSupabaseClient;
}
it("uses only the authenticated RPC, bounds size and verifies checksum on every read", async () => {
  const token = randomUUID();
  const bytes = Buffer.from("fictional workbook bytes");
  const record = {
    token,
    fileName: "demo.xlsx",
    sha256: createHash("sha256").update(bytes).digest("hex"),
    uploadedBy: user,
    uploadedAt: new Date().toISOString(),
    hex: bytes.toString("hex"),
  };
  const rpc = vi.fn().mockResolvedValue({ data: record, error: null });
  const storage = createStagingStorage(client(rpc), property, user);
  expect((await storage.read(token))?.bytes).toEqual(bytes);
  expect(rpc).toHaveBeenCalledWith(
    "import_upload",
    expect.objectContaining({ p_property_id: property, p_action: "read", p_token: token }),
  );
  rpc.mockResolvedValue({ data: { ...record, hex: "6162" }, error: null });
  await expect(storage.read(token)).rejects.toThrow("archivo privado");
  rpc.mockResolvedValue({ data: { ...record, uploadedBy: randomUUID() }, error: null });
  await expect(storage.read(token)).rejects.toThrow();
  await expect(storage.stage("demo.xlsx", Buffer.alloc(MAX_UPLOAD_BYTES + 1))).rejects.toThrow();
  await expect(storage.stage("demo.xlsx", Buffer.alloc(0))).rejects.toThrow();
});
describe("storage failures", () => {
  it("keeps absent tokens distinct from database failures and never exposes raw errors", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const storage = createStagingStorage(client(rpc), property, user);
    expect(await storage.read(randomUUID())).toBeNull();
    expect(await storage.read("../private")).toBeNull();
    rpc.mockResolvedValue({ data: null, error: { message: "SECRET" } });
    await expect(storage.read(randomUUID())).rejects.toThrow("archivo privado");
    await expect(storage.stage("demo.xlsx", Buffer.from("test"))).rejects.not.toThrow("SECRET");
  });
});
