// Property configuration (P19): profile, currencies, room types/rooms, assistant hotel facts,
// channel accounts (non-secret identity only) and staff memberships. Every write goes through
// the permission-checked, audited SQL functions property_create / property_configure /
// property_staff_mutate; this module adds Spanish validation and outcome messages only.
import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";
import type { Actor } from "@/contracts/access";
import type { FailedResult, OperationResult } from "@/contracts/result";
import { hotelFactSchema, parseHotelFacts, type HotelFact } from "@/modules/assistant";
import type { Json } from "@/platform/supabase/database.types";
import type { AppSupabaseClient } from "@/platform/supabase/types";

export const HOTEL_TOPICS = hotelFactSchema.shape.topic.options;
export type HotelTopic = (typeof HOTEL_TOPICS)[number];

/** Channels configured here. Booking.com/Expedia accounts live in /canales (P14 OTA settings). */
export const CHANNELS = ["email", "whatsapp"] as const;
export const OTA_CHANNELS = ["booking", "expedia"] as const;
export type ChannelKind = (typeof CHANNELS)[number] | (typeof OTA_CHANNELS)[number];

export const CHANNEL_LABELS: Record<ChannelKind, string> = {
  email: "Correo electrónico",
  whatsapp: "WhatsApp",
  booking: "Booking.com",
  expedia: "Expedia",
};

export const TOPIC_LABELS: Record<HotelTopic, string> = {
  checkin: "Entrada (check-in)",
  checkout: "Salida (check-out)",
  parking: "Parqueo",
  pets: "Mascotas",
  breakfast: "Desayuno",
  wifi: "Wi-Fi",
  tours: "Tours",
  transport: "Transporte",
  cancellation: "Cancelación",
  payment: "Formas de pago",
  location: "Ubicación",
  children: "Niños",
  complaints: "Quejas y atención",
  other: "Otro",
};

/** Common IANA zones offered in the form; any valid Area/City zone is accepted. */
export const COMMON_TIMEZONES = [
  "America/Costa_Rica",
  "America/Panama",
  "America/Managua",
  "America/Guatemala",
  "America/Mexico_City",
  "America/Bogota",
  "America/Lima",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "Europe/Madrid",
] as const;

const VALIDATION: Record<string, { message: string; field?: string }> = {
  operation_invalid: {
    message: "La operación no es válida. Revise los datos y recargue la página.",
  },
  slug_invalid: {
    message: "El identificador debe tener 2 a 64 letras minúsculas, números o guiones.",
    field: "slug",
  },
  slug_taken: { message: "Ya existe una propiedad con ese identificador.", field: "slug" },
  name_invalid: {
    message: "Indique el nombre de la propiedad (máximo 200 caracteres).",
    field: "name",
  },
  timezone_invalid: {
    message: "Seleccione una zona horaria válida, por ejemplo America/Costa_Rica.",
    field: "timezone",
  },
  timezone_locked: {
    message:
      "No se puede cambiar la zona horaria: la propiedad ya tiene reservas y sus noches cambiarían de fecha.",
    field: "timezone",
  },
  currency_invalid: {
    message: "La moneda debe ser un código ISO de 3 letras mayúsculas, por ejemplo USD o CRC.",
    field: "currency",
  },
  currency_not_configured: {
    message: "La moneda principal debe estar habilitada primero en la lista de monedas.",
    field: "defaultCurrency",
  },
  currency_in_use: {
    message:
      "Esa moneda ya se usa en folios, movimientos o el catálogo; no se puede quitar ni cambiar sus decimales.",
    field: "currency",
  },
  currency_is_default: {
    message: "No se puede quitar la moneda principal. Cambie primero la moneda principal.",
    field: "currency",
  },
  scale_invalid: { message: "Los decimales deben ser 0, 1, 2 o 3.", field: "scale" },
  check_in_invalid: {
    message: "Indique la hora de entrada en formato HH:MM.",
    field: "checkInTime",
  },
  check_out_invalid: {
    message: "Indique la hora de salida en formato HH:MM.",
    field: "checkOutTime",
  },
  sender_name_invalid: {
    message: "Indique un nombre de remitente válido (máximo 120 caracteres).",
    field: "senderName",
  },
  display_name_invalid: {
    message: "Indique el nombre visible (máximo 120 caracteres).",
    field: "displayName",
  },
  room_type_code_invalid: {
    message: "El código del tipo debe tener 1 a 16 letras mayúsculas, números, guion o guion bajo.",
    field: "code",
  },
  room_type_code_taken: {
    message: "Ya existe un tipo de habitación con ese código.",
    field: "code",
  },
  room_type_name_invalid: {
    message: "Indique el nombre del tipo (máximo 120 caracteres).",
    field: "name",
  },
  max_occupancy_invalid: {
    message: "La ocupación máxima debe estar entre 1 y 20 personas.",
    field: "maxOccupancy",
  },
  room_type_has_active_rooms: {
    message: "Desactive primero las habitaciones de este tipo.",
    field: "active",
  },
  room_type_invalid: {
    message: "Seleccione un tipo de habitación activo de esta propiedad.",
    field: "roomTypeId",
  },
  room_type_immutable: {
    message: "Una habitación existente no puede cambiar de tipo. Desactívela y cree otra.",
    field: "roomTypeId",
  },
  room_code_invalid: {
    message: "El número o código de la habitación debe tener 1 a 16 caracteres.",
    field: "code",
  },
  room_code_taken: { message: "Ya existe una habitación con ese código.", field: "code" },
  room_name_invalid: {
    message: "Indique el nombre de la habitación (máximo 120 caracteres).",
    field: "name",
  },
  fact_invalid: { message: "Los datos del hotel no son válidos." },
  fact_key_invalid: { message: "La clave del dato no es válida." },
  fact_topic_invalid: { message: "Seleccione un tema de la lista.", field: "topic" },
  fact_label_invalid: {
    message: "Indique un título corto (máximo 120 caracteres).",
    field: "label",
  },
  fact_es_invalid: {
    message: "Escriba el texto en español (máximo 1000 caracteres).",
    field: "es",
  },
  fact_en_invalid: { message: "El texto en inglés no puede superar 1000 caracteres.", field: "en" },
  facts_limit: { message: "Se alcanzó el máximo de 100 datos del hotel." },
  channel_invalid: { message: "Seleccione un canal de la lista.", field: "channel" },
  channel_managed_by_ota: {
    message: "Las cuentas de Booking.com y Expedia se configuran en la sección Canales.",
    field: "channel",
  },
  provider_invalid: { message: "Indique el proveedor (máximo 64 caracteres).", field: "provider" },
  account_ref_invalid: {
    message:
      "La referencia de cuenta debe empezar con letra o número y usar solo letras, números, punto, guion o guion bajo.",
    field: "accountRef",
  },
  account_ref_taken: {
    message: "Esa referencia de cuenta ya está registrada para este proveedor.",
    field: "accountRef",
  },
  address_invalid: {
    message: "La dirección de correo del remitente no es válida.",
    field: "address",
  },
  address_required: {
    message: "Una cuenta de correo necesita la dirección del remitente.",
    field: "address",
  },
  channel_already_enabled: {
    message: "Ya hay otra cuenta activa para ese canal. Desactívela primero.",
    field: "enabled",
  },
  email_invalid: { message: "Ingrese un correo electrónico válido.", field: "email" },
  role_invalid: { message: "Seleccione el rol: propietario/a o recepción.", field: "role" },
  password_invalid: {
    message: "Para un usuario nuevo, la contraseña inicial debe tener entre 12 y 72 caracteres.",
    field: "password",
  },
  self_change_forbidden: { message: "No puede cambiar ni revocar su propio acceso." },
  last_owner: {
    message: "La propiedad debe conservar al menos un propietario/a activo.",
  },
};

const NOT_FOUND: Record<string, string> = {
  property_not_found: "La propiedad no existe.",
  currency_not_found: "Esa moneda no está habilitada en esta propiedad.",
  room_type_not_found: "El tipo de habitación no existe en esta propiedad.",
  room_not_found: "La habitación no existe en esta propiedad.",
  fact_not_found: "Ese dato del hotel ya no existe.",
  channel_account_not_found: "La cuenta de canal no existe en esta propiedad.",
  membership_not_found: "Ese acceso no existe en esta propiedad.",
};

/** Maps configuration RPC errors to explicit Spanish outcomes. */
export function mapConfigError(
  error: Pick<PostgrestError, "code" | "message" | "details" | "hint">,
): FailedResult {
  if (error.code === "PT401") {
    return {
      status: "denied",
      code: "not_authenticated",
      message: "Su sesión expiró. Ingrese de nuevo.",
    };
  }
  if (error.code === "PT403") {
    return {
      status: "denied",
      code: "permission_denied",
      message: "Su rol no tiene permiso para esta configuración.",
    };
  }
  if (error.code === "PT404" && error.message in NOT_FOUND) {
    return { status: "not_found", code: error.message, message: NOT_FOUND[error.message]! };
  }
  if (error.code === "PT422" && error.details && error.details in VALIDATION) {
    const entry = VALIDATION[error.details]!;
    return {
      status: "validation",
      code: error.details,
      message: entry.message,
      field: entry.field,
    };
  }
  if (error.code === "PT409" && error.message === "room_unavailable") {
    return {
      status: "conflict",
      code: "room_unavailable",
      message:
        "La habitación tiene reservas asignadas o bloqueos futuros. Reasígnelos antes de desactivarla.",
    };
  }
  if (error.code === "PT409" && error.message === "inventory_unavailable") {
    return {
      status: "conflict",
      code: "inventory_unavailable",
      message:
        "Desactivar esta habitación dejaría noches con más reservas que habitaciones de ese tipo.",
    };
  }
  return {
    status: "retryable_failure",
    code: "config_failed",
    message: "No se pudo guardar la configuración. Intente de nuevo.",
    correlationId: crypto.randomUUID(),
  };
}

const invalid = (code: string, message: string, field?: string): FailedResult => ({
  status: "validation",
  code,
  message,
  field,
});

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const profileSchema = z.object({
  name: z.string().trim().min(1).max(200),
  timezone: z.string().trim().min(3).max(64),
  defaultCurrency: z
    .string()
    .trim()
    .regex(/^[A-Z]{3}$/),
  checkInTime: time,
  checkOutTime: time,
});
export type ProfileInput = z.infer<typeof profileSchema>;

export const newPropertySchema = profileSchema.extend({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]{2,64}$/),
  scale: z.coerce.number().int().min(0).max(3),
  ownerDisplayName: z.string().trim().min(1).max(120),
  isFixture: z.boolean(),
});
export type NewPropertyInput = z.input<typeof newPropertySchema>;

export const roomTypeSchema = z.object({
  id: z.uuid().optional(),
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_-]{1,16}$/),
  name: z.string().trim().min(1).max(120),
  maxOccupancy: z.coerce.number().int().min(1).max(20),
  sortOrder: z.coerce.number().int().min(0).max(9999).default(0),
  active: z.boolean().default(true),
});
export type RoomTypeInput = z.input<typeof roomTypeSchema>;

export const roomSchema = z.object({
  id: z.uuid().optional(),
  roomTypeId: z.uuid(),
  code: z.string().trim().min(1).max(16),
  name: z.string().trim().min(1).max(120),
  sortOrder: z.coerce.number().int().min(0).max(9999).default(0),
  active: z.boolean().default(true),
});
export type RoomInput = z.input<typeof roomSchema>;

export const factInputSchema = z.object({
  key: z
    .string()
    .regex(/^[a-z0-9_]{2,40}$/)
    .optional(),
  topic: z.enum(HOTEL_TOPICS),
  label: z.string().trim().min(1).max(120),
  es: z.string().trim().min(1).max(1000),
  en: z.string().trim().max(1000).optional(),
});
export type FactInput = z.input<typeof factInputSchema>;

export const channelAccountSchema = z.object({
  id: z.uuid().optional(),
  channel: z.enum(CHANNELS),
  provider: z.string().trim().min(1).max(64),
  accountRef: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/),
  address: z.string().trim().max(320).optional(),
  senderName: z
    .string()
    .trim()
    .max(120)
    .refine((name) => !/\p{Cc}/u.test(name))
    .optional(),
  enabled: z.boolean().default(true),
});
export type ChannelAccountInput = z.input<typeof channelAccountSchema>;

export const provisionSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  role: z.enum(["owner", "reception"]),
  displayName: z.string().trim().min(1).max(120),
  password: z.string().max(72).optional(),
});
export type ProvisionInput = z.input<typeof provisionSchema>;

/** First failing field of a zod error, mapped onto the SQL validation vocabulary. */
function zodFailure(issues: z.core.$ZodIssue[], fields: Record<string, string>): FailedResult {
  const path = String(issues[0]?.path[0] ?? "");
  const code = fields[path] ?? "operation_invalid";
  const entry = VALIDATION[code] ?? VALIDATION.operation_invalid!;
  return invalid(code, entry.message, entry.field ?? path);
}

/** Lower-case ASCII key for a new hotel fact, unique among the existing keys. */
export function factKeyFor(label: string, existing: ReadonlySet<string>): string {
  const base =
    label
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 32) || "dato";
  const padded = base.length < 2 ? `${base}_x` : base;
  if (!existing.has(padded)) return padded;
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${padded}_${n}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${padded}_${Date.now()}`.slice(0, 40);
}

export interface PropertyProfile {
  id: string;
  slug: string;
  name: string;
  timezone: string;
  defaultCurrency: string;
  checkInTime: string;
  checkOutTime: string;
  isFixture: boolean;
}

export interface CurrencySetting {
  currency: string;
  scale: number;
}

export interface RoomTypeSetting {
  id: string;
  code: string;
  name: string;
  maxOccupancy: number;
  sortOrder: number;
  active: boolean;
  rooms: { id: string; code: string; name: string; sortOrder: number; active: boolean }[];
}

export interface ChannelAccountSetting {
  id: string;
  channel: ChannelKind;
  provider: string;
  accountRef: string;
  address: string | null;
  senderName: string | null;
  enabled: boolean;
}

export interface StaffMember {
  membershipId: string;
  userId: string;
  email: string | null;
  displayName: string;
  role: "owner" | "reception";
  active: boolean;
}

export interface MyProperty {
  id: string;
  name: string;
  role: "owner" | "reception";
}

/** Properties the signed-in user can act in (active memberships), for the switcher. */
export async function listMyProperties(client: AppSupabaseClient): Promise<MyProperty[]> {
  const { data: claims } = await client.auth.getClaims();
  const userId = claims?.claims?.sub;
  if (!userId) return [];
  const { data } = await client
    .from("memberships")
    .select("role, property_id, properties(id, name)")
    .eq("user_id", userId)
    .eq("active", true);
  return (data ?? [])
    .filter((m) => m.properties)
    .map((m) => ({ id: m.property_id, name: m.properties!.name, role: m.role }))
    .sort((a, b) => a.name.localeCompare(b.name, "es"));
}

/** Creates a new property owned by the signed-in owner (needs property.configure somewhere). */
export async function createProperty(
  client: AppSupabaseClient,
  input: NewPropertyInput,
): Promise<OperationResult<{ propertyId: string; slug: string }>> {
  const parsed = newPropertySchema.safeParse(input);
  if (!parsed.success) {
    return zodFailure(parsed.error.issues, {
      name: "name_invalid",
      slug: "slug_invalid",
      timezone: "timezone_invalid",
      defaultCurrency: "currency_invalid",
      scale: "scale_invalid",
      checkInTime: "check_in_invalid",
      checkOutTime: "check_out_invalid",
      ownerDisplayName: "display_name_invalid",
    });
  }
  const v = parsed.data;
  const { data, error } = await client.rpc("property_create", {
    p_payload: {
      slug: v.slug,
      name: v.name,
      timezone: v.timezone,
      default_currency: v.defaultCurrency,
      minor_unit_scale: String(v.scale),
      check_in_time: v.checkInTime,
      check_out_time: v.checkOutTime,
      owner_display_name: v.ownerDisplayName,
      is_fixture: v.isFixture,
    },
  });
  if (error) {
    const failed = mapConfigError(error);
    // On the creation form the currency field is the principal currency.
    return failed.status === "validation" && failed.field === "currency"
      ? { ...failed, field: "defaultCurrency" }
      : failed;
  }
  const result = data as { property_id: string; slug: string };
  return { status: "ok", data: { propertyId: result.property_id, slug: result.slug } };
}

export function createPropertyConfigService(client: AppSupabaseClient, actor: Actor) {
  const propertyId = actor.property.id;

  async function configure(
    action: string,
    payload: Record<string, unknown>,
  ): Promise<OperationResult<{ id: string | null }>> {
    const { data, error } = await client.rpc("property_configure", {
      p_property_id: propertyId,
      p_action: action,
      p_payload: payload as Json,
    });
    if (error) return mapConfigError(error);
    return { status: "ok", data: { id: (data as { id?: string | null })?.id ?? null } };
  }

  async function staffMutate(
    action: string,
    payload: Record<string, unknown>,
  ): Promise<OperationResult<{ membershipId: string; loginCreated: boolean }>> {
    const { data, error } = await client.rpc("property_staff_mutate", {
      p_property_id: propertyId,
      p_action: action,
      p_payload: payload as Json,
    });
    if (error) return mapConfigError(error);
    const result = data as { membership_id: string; login_created?: boolean };
    return {
      status: "ok",
      data: { membershipId: result.membership_id, loginCreated: result.login_created === true },
    };
  }

  return {
    async getProfile(): Promise<PropertyProfile | null> {
      const { data, error } = await client
        .from("properties")
        .select(
          "id, slug, name, timezone, default_currency, check_in_time, check_out_time, is_fixture",
        )
        .eq("id", propertyId)
        .maybeSingle();
      if (error || !data) return null;
      return {
        id: data.id,
        slug: data.slug,
        name: data.name,
        timezone: data.timezone,
        defaultCurrency: data.default_currency,
        checkInTime: data.check_in_time.slice(0, 5),
        checkOutTime: data.check_out_time.slice(0, 5),
        isFixture: data.is_fixture,
      };
    },

    async listCurrencies(): Promise<CurrencySetting[] | null> {
      const { data, error } = await client
        .from("finance_currencies")
        .select("currency, minor_unit_scale")
        .eq("property_id", propertyId)
        .order("currency");
      if (error || !data) return null;
      return data.map((c) => ({ currency: c.currency, scale: c.minor_unit_scale }));
    },

    async listRoomTypes(): Promise<RoomTypeSetting[] | null> {
      const { data, error } = await client
        .from("room_types")
        .select(
          "id, code, name, max_occupancy, sort_order, active, rooms(id, code, name, sort_order, active)",
        )
        .eq("property_id", propertyId)
        .order("sort_order")
        .order("code");
      if (error || !data) return null;
      return data.map((t) => ({
        id: t.id,
        code: t.code,
        name: t.name,
        maxOccupancy: t.max_occupancy,
        sortOrder: t.sort_order,
        active: t.active,
        rooms: t.rooms
          .map((r) => ({
            id: r.id,
            code: r.code,
            name: r.name,
            sortOrder: r.sort_order,
            active: r.active,
          }))
          .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code)),
      }));
    },

    async listHotelFacts(): Promise<HotelFact[] | null> {
      const { data, error } = await client
        .from("assistant_settings")
        .select("hotel_facts")
        .eq("property_id", propertyId)
        .maybeSingle();
      if (error) return null;
      return parseHotelFacts(data?.hotel_facts ?? []);
    },

    async listChannelAccounts(): Promise<ChannelAccountSetting[] | null> {
      const { data, error } = await client
        .from("channel_accounts")
        .select("id, channel, provider, account_ref, address, sender_name, enabled")
        .eq("property_id", propertyId)
        .order("channel")
        .order("created_at");
      if (error || !data) return null;
      return data.map((a) => ({
        id: a.id,
        channel: a.channel as ChannelKind,
        provider: a.provider,
        accountRef: a.account_ref,
        address: a.address,
        senderName: a.sender_name,
        enabled: a.enabled,
      }));
    },

    async listStaff(): Promise<OperationResult<StaffMember[]>> {
      const { data, error } = await client.rpc("property_staff", { p_property_id: propertyId });
      if (error) return mapConfigError(error);
      const rows = (data ?? []) as {
        membership_id: string;
        user_id: string;
        email: string | null;
        display_name: string;
        role: "owner" | "reception";
        active: boolean;
      }[];
      return {
        status: "ok",
        data: rows.map((r) => ({
          membershipId: r.membership_id,
          userId: r.user_id,
          email: r.email,
          displayName: r.display_name,
          role: r.role,
          active: r.active,
        })),
      };
    },

    async updateProfile(input: ProfileInput) {
      const parsed = profileSchema.safeParse(input);
      if (!parsed.success) {
        return zodFailure(parsed.error.issues, {
          name: "name_invalid",
          timezone: "timezone_invalid",
          defaultCurrency: "currency_invalid",
          checkInTime: "check_in_invalid",
          checkOutTime: "check_out_invalid",
        });
      }
      const v = parsed.data;
      const result = await configure("update_profile", {
        name: v.name,
        timezone: v.timezone,
        default_currency: v.defaultCurrency,
        check_in_time: v.checkInTime,
        check_out_time: v.checkOutTime,
      });
      if (result.status === "validation" && result.field === "currency") {
        return { ...result, field: "defaultCurrency" };
      }
      return result;
    },

    async setCurrency(input: { currency: string; scale: string | number }) {
      const currency = input.currency.trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) {
        return invalid("currency_invalid", VALIDATION.currency_invalid!.message, "currency");
      }
      if (!/^[0-3]$/.test(String(input.scale))) {
        return invalid("scale_invalid", VALIDATION.scale_invalid!.message, "scale");
      }
      return configure("set_currency", { currency, minor_unit_scale: String(input.scale) });
    },

    removeCurrency(currency: string) {
      return configure("remove_currency", { currency });
    },

    async saveRoomType(input: RoomTypeInput) {
      const parsed = roomTypeSchema.safeParse(input);
      if (!parsed.success) {
        return zodFailure(parsed.error.issues, {
          code: "room_type_code_invalid",
          name: "room_type_name_invalid",
          maxOccupancy: "max_occupancy_invalid",
        });
      }
      const v = parsed.data;
      return configure("save_room_type", {
        id: v.id ?? null,
        code: v.code,
        name: v.name,
        max_occupancy: String(v.maxOccupancy),
        sort_order: v.sortOrder,
        active: v.active,
      });
    },

    async saveRoom(input: RoomInput) {
      const parsed = roomSchema.safeParse(input);
      if (!parsed.success) {
        return zodFailure(parsed.error.issues, {
          roomTypeId: "room_type_invalid",
          code: "room_code_invalid",
          name: "room_name_invalid",
        });
      }
      const v = parsed.data;
      return configure("save_room", {
        id: v.id ?? null,
        room_type_id: v.roomTypeId,
        code: v.code,
        name: v.name,
        sort_order: v.sortOrder,
        active: v.active,
      });
    },

    async saveHotelFact(input: FactInput, existingKeys: ReadonlySet<string>) {
      const parsed = factInputSchema.safeParse(input);
      if (!parsed.success) {
        return zodFailure(parsed.error.issues, {
          topic: "fact_topic_invalid",
          label: "fact_label_invalid",
          es: "fact_es_invalid",
          en: "fact_en_invalid",
        });
      }
      const v = parsed.data;
      return configure("save_hotel_fact", {
        key: v.key ?? factKeyFor(v.label, existingKeys),
        topic: v.topic,
        label: v.label,
        es: v.es,
        en: v.en ? v.en : null,
      });
    },

    removeHotelFact(key: string) {
      return configure("remove_hotel_fact", { key });
    },

    async saveChannelAccount(input: ChannelAccountInput) {
      const parsed = channelAccountSchema.safeParse(input);
      if (!parsed.success) {
        return zodFailure(parsed.error.issues, {
          channel: "channel_invalid",
          provider: "provider_invalid",
          accountRef: "account_ref_invalid",
          address: "address_invalid",
          senderName: "sender_name_invalid",
        });
      }
      const v = parsed.data;
      return configure("save_channel_account", {
        id: v.id ?? null,
        channel: v.channel,
        provider: v.provider,
        account_ref: v.accountRef,
        address: v.address ? v.address : null,
        ...(v.senderName !== undefined ? { sender_name: v.senderName || null } : {}),
        enabled: v.enabled,
      });
    },

    async provisionStaff(input: ProvisionInput) {
      const parsed = provisionSchema.safeParse(input);
      if (!parsed.success) {
        return zodFailure(parsed.error.issues, {
          email: "email_invalid",
          role: "role_invalid",
          displayName: "display_name_invalid",
          password: "password_invalid",
        });
      }
      const v = parsed.data;
      return staffMutate("provision", {
        email: v.email,
        role: v.role,
        display_name: v.displayName,
        password: v.password ? v.password : null,
      });
    },

    deactivateStaff(membershipId: string) {
      return staffMutate("deactivate", { membership_id: membershipId });
    },

    reactivateStaff(membershipId: string) {
      return staffMutate("reactivate", { membership_id: membershipId });
    },
  };
}

export type PropertyConfigService = ReturnType<typeof createPropertyConfigService>;
