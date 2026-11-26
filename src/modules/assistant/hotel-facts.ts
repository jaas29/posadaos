// Configurable hotel facts (assistant_settings.hotel_facts). These are the only policy text the
// assistant may restate; a property without configured facts gets explicit "unknown" facts.
import { z } from "zod";
import type { GroundingFact } from "./types";

export const HOTEL_TOPICS = [
  "checkin",
  "checkout",
  "parking",
  "pets",
  "breakfast",
  "wifi",
  "tours",
  "transport",
  "cancellation",
  "payment",
  "location",
  "children",
  "complaints",
  "other",
] as const;
export type HotelTopic = (typeof HOTEL_TOPICS)[number];

export const hotelFactSchema = z.object({
  key: z.string().regex(/^[a-z0-9_]{2,40}$/),
  topic: z.enum(HOTEL_TOPICS),
  label: z.string().trim().min(1).max(120),
  es: z.string().trim().min(1).max(1000),
  en: z.string().trim().min(1).max(1000).optional(),
});
export type HotelFact = z.infer<typeof hotelFactSchema>;

export interface AssistantSettings {
  hotelFacts: HotelFact[];
  fixtureProvider: boolean;
  dailyRequestLimit: number;
}

export const DEFAULT_DAILY_LIMIT = 200;

/** Parses stored facts; malformed entries are dropped rather than shown to the model. */
export function parseHotelFacts(value: unknown): HotelFact[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 100).flatMap((item) => {
    const parsed = hotelFactSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

export function hotelFactsToGrounding(facts: HotelFact[]): GroundingFact[] {
  if (facts.length === 0) {
    return [
      {
        id: "hotel:sin_datos",
        source: "hotel",
        topic: "other",
        label: "Datos del hotel",
        value:
          "Desconocido: esta propiedad no tiene datos del hotel configurados para el asistente (horarios, políticas, servicios).",
        unknown: true,
      },
    ];
  }
  return facts.map((f) => ({
    id: `hotel:${f.key}`,
    source: "hotel",
    topic: f.topic,
    label: f.label,
    value: f.es,
    ...(f.en ? { valueEn: f.en } : {}),
  }));
}
