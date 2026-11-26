// Durable, private PostgreSQL storage. Every call uses the caller's authenticated
// Supabase session; the database rechecks permission, property and uploader.
import { createHash } from "node:crypto";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import { z } from "zod";

export const STAGED_TTL_MS = 2 * 60 * 60 * 1000;
export const MAX_UPLOAD_BYTES = 1024 * 1024;
const tokenSchema = z.uuid();
const fileSchema = z.object({
  token: z.uuid(),
  fileName: z.string(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  uploadedBy: z.uuid(),
  uploadedAt: z.iso.datetime({ offset: true }),
  hex: z
    .string()
    .max(MAX_UPLOAD_BYTES * 2)
    .regex(/^(?:[0-9a-f]{2})+$/),
});
export interface StagedFile {
  token: string;
  fileName: string;
  sha256: string;
  uploadedBy: string;
  uploadedAt: string;
  bytes: Buffer;
}
export class StagingUnavailableError extends Error {
  constructor() {
    super("No se pudo acceder al archivo privado; vuelva a intentarlo.");
  }
}

export function createStagingStorage(
  client: AppSupabaseClient,
  propertyId: string,
  userId: string,
) {
  async function rpc(
    action: string,
    token: string | null = null,
    name: string | null = null,
    hex: string | null = null,
  ) {
    const result = await client.rpc("import_upload", {
      p_property_id: propertyId,
      p_action: action,
      ...(token === null ? {} : { p_token: token }),
      ...(name === null ? {} : { p_name: name }),
      ...(hex === null ? {} : { p_hex: hex }),
    });
    if (result.error) throw new StagingUnavailableError();
    return result.data;
  }
  return {
    async stage(fileName: string, bytes: Buffer): Promise<{ token: string }> {
      if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES) throw new StagingUnavailableError();
      const name = fileName.replace(/[\\/]/g, "_").slice(0, 255) || "reporte.xlsx";
      return z
        .object({ token: tokenSchema })
        .parse(await rpc("stage", null, name, bytes.toString("hex")));
    },
    async read(token: string): Promise<StagedFile | null> {
      if (!tokenSchema.safeParse(token).success) return null;
      const raw = await rpc("read", token);
      if (raw === null) return null;
      const parsed = fileSchema.safeParse(raw);
      if (!parsed.success) throw new StagingUnavailableError();
      const { hex, ...meta } = parsed.data;
      const bytes = Buffer.from(hex, "hex");
      if (
        meta.uploadedBy !== userId ||
        createHash("sha256").update(bytes).digest("hex") !== meta.sha256
      )
        throw new StagingUnavailableError();
      return { ...meta, bytes };
    },
    async discard(token: string) {
      if (tokenSchema.safeParse(token).success) await rpc("discard", token);
    },
  };
}
