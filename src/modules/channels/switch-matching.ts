import { z } from "zod";

export const switchProvider = z.enum(["aiosell", "nestiz"]);
export type SwitchProvider = z.infer<typeof switchProvider>;

const status = z.enum(["review", "linked", "created", "conflict", "discarded"]);
const comparison = z.object({
  code: z.string(),
  name: z.string().nullable(),
  source: z.string().nullable(),
  arrival: z.string().nullable(),
  departure: z.string().nullable(),
  adults: z.number().nullable(),
  children: z.number().nullable(),
  roomLabels: z.array(z.string()),
  physicalRooms: z.array(z.string()),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  totalMinor: z
    .string()
    .regex(/^-?\d+$/)
    .nullable(),
});

const item = z.object({
  id: z.string(),
  status,
  incoming: comparison.extend({ status: z.string() }),
  candidates: z.array(
    comparison.extend({
      id: z.uuid(),
      sourceReference: z.string().nullable(),
      score: z.number(),
      differences: z.array(z.string()),
    }),
  ),
});

export const switchStatus = z.object({
  active: z.boolean(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  queued: z.number(),
  counts: z.record(status, z.number()),
  rows: z.array(item.extend({ token: z.string(), conflict: z.boolean() })),
  preview: z.array(item),
});

export type SwitchComparison = z.infer<typeof comparison>;
export type SwitchItem = z.infer<typeof item>;
