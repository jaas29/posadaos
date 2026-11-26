// Deduplication/idempotency keys and payload hashing. Keys are built from encoded segments so
// that a provider value containing the separator can never collide with another key.
import { createHash } from "node:crypto";

const KEY_VERSION = "v1";
const MAX_SEGMENT = 256;

export class ChannelKeyError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ChannelKeyError";
  }
}

function segment(value: string | null | undefined, code: string): string {
  const trimmed = (value ?? "").trim();
  if (trimmed.length === 0 || trimmed.length > MAX_SEGMENT) throw new ChannelKeyError(code);
  return encodeURIComponent(trimmed);
}

export interface InboxKeyParts {
  provider: string;
  accountRef: string;
  providerEventId?: string | null;
  providerReference?: string | null;
  providerVersion?: string | null;
}

/**
 * Inbox deduplication key, scoped by provider and account.
 * - With a provider event id: `inbox:v1:<provider>:<account>:evt:<eventId>`.
 * - Otherwise reference plus version: `inbox:v1:<provider>:<account>:ref:<reference>@<version>`.
 * A reference without a version cannot be deduplicated safely (a later modification would be
 * treated as a replay), so it is rejected.
 */
export function inboxDedupeKey(parts: InboxKeyParts): string {
  const provider = segment(parts.provider, "provider_required");
  const account = segment(parts.accountRef, "account_required");
  const head = `inbox:${KEY_VERSION}:${provider}:${account}`;
  if (parts.providerEventId != null && parts.providerEventId.trim() !== "") {
    return `${head}:evt:${segment(parts.providerEventId, "event_id_invalid")}`;
  }
  const reference = segment(parts.providerReference, "event_identity_required");
  const version = segment(parts.providerVersion, "event_version_required");
  return `${head}:ref:${reference}@${version}`;
}

/** Outbox idempotency key: scoped by provider/account plus the business key. */
export function outboxDedupeKey(provider: string, accountRef: string, idempotencyKey: string) {
  return [
    "outbox",
    KEY_VERSION,
    segment(provider, "provider_required"),
    segment(accountRef, "account_required"),
    segment(idempotencyKey, "idempotency_key_required"),
  ].join(":");
}

/** Ordering scope for inventory/rate/restriction snapshots of one sellable product. */
export function inventoryScopeKey(parts: {
  provider: string;
  accountRef: string;
  propertyId: string;
  roomTypeId: string;
  ratePlanId?: string | null;
}): string {
  return [
    "scope",
    KEY_VERSION,
    segment(parts.provider, "provider_required"),
    segment(parts.accountRef, "account_required"),
    segment(parts.propertyId, "property_required"),
    segment(parts.roomTypeId, "room_type_required"),
    parts.ratePlanId ? segment(parts.ratePlanId, "rate_plan_invalid") : "-",
  ].join(":");
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    );
  }
  if (typeof value === "bigint") return value.toString();
  return value;
}

/** sha256 hex of raw bytes/text (e.g. the verified provider body before parsing). */
export function hashRawPayload(raw: string | Uint8Array): string {
  return createHash("sha256").update(raw).digest("hex");
}

/** sha256 hex of a normalized value with sorted keys (stable across key order). */
export function hashNormalized(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");
}

export function isPayloadHash(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}
