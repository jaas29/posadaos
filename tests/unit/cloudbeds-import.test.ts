// P16 parsing and mapping (pure): exact headers, strict dates/integers, status map,
// quarantine reasons, duplicates, currency guard and negative balances. Fictional data.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { LocalDate } from "@/contracts/dates";
import {
  buildImportPlan,
  CLOUDBEDS_COLUMNS,
  CLOUDBEDS_STATUS_MAP,
  formatMinor,
  resolveHistoryType,
  isCombinedCategory,
  parseCloudbedsSheet,
  parseRoomLabels,
  parseSourceDate,
  readWorkbookCells,
  splitOccupants,
  toApplyPayload,
  type ParsedRow,
  type PlanInput,
  type RawCell,
} from "@/modules/migration";
import {
  FIXTURE_HEADERS,
  ROOM_FIXTURE_HEADERS,
  standardRows,
  toCells,
  toCellsWithRooms,
  workbookFromRows,
  type FixtureRow,
} from "../fixtures/cloudbeds-xlsx";

const TYPES = [
  { id: "t-std", code: "STD", name: "Habitación Estándar", maxOccupancy: 2 },
  { id: "t-fam", code: "FAM", name: "Cabina Familiar", maxOccupancy: 4 },
  { id: "t-sui", code: "SUI", name: "Suite Vista al Volcán", maxOccupancy: 2 },
];
const USD = { currency: "USD", scale: 2 };

function parse(rows: FixtureRow[]): ParsedRow[] {
  const result = parseCloudbedsSheet([[...FIXTURE_HEADERS], ...rows.map(toCells)]);
  if (result.status !== "ok") throw new Error(result.message);
  return result.rows;
}

function plan(rows: ParsedRow[], extra: Partial<PlanInput> = {}) {
  return buildImportPlan({
    rows,
    roomTypes: TYPES,
    categoryMap: {},
    existing: new Map(),
    recordedSummaries: new Set(),
    currency: USD,
    ...extra,
  });
}

const rows = () => parse(standardRows("2028-03-01", "FX"));
const byId = (p: ReturnType<typeof plan>, id: string) =>
  p.rows.filter((r) => r.row.sourceId === id);

describe("Cloudbeds source contract", () => {
  it("uses the exact 16 headers and status map from INTEGRATIONS.md", () => {
    expect(CLOUDBEDS_COLUMNS.map((c) => c.header)).toEqual([...FIXTURE_HEADERS]);
    expect(CLOUDBEDS_COLUMNS).toHaveLength(16);
    expect(CLOUDBEDS_STATUS_MAP).toEqual({
      "Checked Out": "checked_out",
      Confirmado: "confirmed",
      Cancelado: "cancelled",
      Hospedado: "in_house",
      "No Show": "no_show",
      "Confirmación Pendiente": "pending",
    });
  });

  it("rejects a sheet missing a required header and imports nothing", () => {
    const headers = FIXTURE_HEADERS.filter((h) => h !== "Saldo pendiente");
    const result = parseCloudbedsSheet([[...headers], ["x"]]);
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.code).toBe("headers_missing");
      expect(result.missingHeaders).toEqual(["Saldo pendiente"]);
    }
  });

  it("parses strict DD/MM/YYYY text dates only", () => {
    expect(parseSourceDate("05/03/2028")).toBe("2028-03-05");
    expect(parseSourceDate("31/02/2028")).toBeNull();
    expect(parseSourceDate("2028-03-05")).toBeNull();
    expect(parseSourceDate("5/3/2028")).toBeNull();
  });

  it("keeps reservation numbers as text and reports a Date-typed cell as invalid", () => {
    const cells: RawCell[] = toCells(standardRows("2028-03-01", "FX")[0]!);
    cells[3] = "000123";
    cells[5] = new Date(Date.UTC(2028, 2, 1));
    const result = parseCloudbedsSheet([[...FIXTURE_HEADERS], cells]);
    if (result.status !== "ok") throw new Error(result.message);
    expect(result.rows[0]!.sourceId).toBe("000123");
    expect(result.rows[0]!.issues.map((i) => i.code)).toContain("invalid_date");
  });

  it("round-trips a generated fixture workbook through the XLSX parser", async () => {
    const workbook = await readWorkbookCells(workbookFromRows(standardRows("2028-03-01", "FX")));
    if (workbook.status !== "ok") throw new Error(workbook.message);
    const parsed = parseCloudbedsSheet(workbook.cells);
    if (parsed.status !== "ok") throw new Error(parsed.message);
    expect(parsed.rows).toHaveLength(10);
    const first = parsed.rows[0]!;
    expect(first.sourceId).toBe("FX0001");
    expect(first.arrival).toBe("2028-03-01");
    expect(first.departure).toBe("2028-03-03");
    expect(first.status).toBe("confirmed");
    expect(first.text.total).toBe("240");
    expect(parsed.rows[1]!.text.balance).toBe("-50.00");
  });

  it("rejects a file that is not an XLSX workbook", async () => {
    const result = await readWorkbookCells(Buffer.from("no es un libro"));
    expect(result.status).toBe("error");
  });
});

describe("import plan", () => {
  it("maps guest, reservation, stay item and status for importable rows", () => {
    const p = plan(rows());
    const [first] = byId(p, "FX0001");
    expect(first!.outcome).toBe("new");
    expect(first!.booking).toMatchObject({
      fullName: "Rebeca Ficticia Mora",
      email: "rebeca.mora@example.test",
      phone: "+506 0000 8001",
      status: "confirmed",
      roomTypeId: "t-std",
      arrival: "2028-03-01",
      departure: "2028-03-03",
      adults: 2,
      children: 0,
    });
    expect(byId(p, "FX0005")[0]!.booking!.status).toBe("pending");
    expect(byId(p, "FX0004")[0]!.booking!.status).toBe("no_show");
  });

  it("quarantines combined/unknown categories, missing dates and nights mismatches", () => {
    const p = plan(rows());
    const codes = (id: string) => byId(p, id)[0]!.reasons.map((r) => r.code);
    expect(byId(p, "FX0006")[0]!.outcome).toBe("quarantined");
    expect(codes("FX0006")).toContain("combined_category");
    expect(codes("FX0007")).toContain("unknown_category");
    expect(codes("FX0008")).toContain("missing_dates");
    expect(codes("FX0009")).toContain("nights_mismatch");
    expect(p.counts.quarantined).toBe(4);
    for (const id of ["FX0006", "FX0007", "FX0008", "FX0009"]) {
      expect(byId(p, id)[0]!.booking).toBeNull();
    }
  });

  it("detects combined labels and unit quantities", () => {
    expect(isCombinedCategory("Habitación Estándar, Cabina Familiar")).toBe(true);
    expect(isCombinedCategory("Suite Deluxe + Desayuno")).toBe(true);
    expect(isCombinedCategory("2 x Estandar")).toBe(true);
    expect(isCombinedCategory("Villa (2)")).toBe(true);
    expect(isCombinedCategory("Villa")).toBe(false);
    expect(isCombinedCategory("Suite Deluxe")).toBe(false);
  });

  it("lets the owner map an unknown single category but never a combined one", () => {
    const parsed = rows();
    const p = plan(parsed, {
      categoryMap: {
        "paquete luna de miel": "t-sui",
        "habitacion estandar, cabina familiar": "t-fam",
      },
    });
    expect(byId(p, "FX0007")[0]!.outcome).toBe("new");
    expect(byId(p, "FX0007")[0]!.booking!.roomTypeId).toBe("t-sui");
    expect(byId(p, "FX0006")[0]!.outcome).toBe("quarantined");
  });

  it("reports an identical repeated row as a duplicate and conflicting repeats as quarantine", () => {
    const p = plan(rows());
    const group = byId(p, "FX0001");
    expect(group.map((r) => r.outcome)).toEqual(["new", "duplicate_in_file"]);

    const changed = standardRows("2028-03-01", "FX");
    changed[9] = { ...changed[9]!, adults: "1" };
    const q = plan(parse(changed));
    expect(byId(q, "FX0001").map((r) => r.outcome)).toEqual(["quarantined", "quarantined"]);
  });

  it("treats previously imported identical rows as no-ops and changed ones as updates", () => {
    const parsed = rows();
    const first = parsed.find((r) => r.sourceId === "FX0001")!;
    const second = parsed.find((r) => r.sourceId === "FX0002")!;
    const p = plan(parsed, {
      existing: new Map([
        ["FX0001", first.rowHash],
        ["FX0002", "0".repeat(64)],
      ]),
      recordedSummaries: new Set(["FX0001"]),
    });
    expect(byId(p, "FX0001")[0]!.outcome).toBe("already_imported");
    expect(byId(p, "FX0001")[0]!.financial).toBe("already_recorded");
    expect(byId(p, "FX0002")[0]!.outcome).toBe("update");
    expect(byId(p, "FX0002")[0]!.reasons).toEqual([]);
    expect(p.counts.updates).toBe(1);
    expect(second.rowHash).not.toBe("0".repeat(64));
  });

  it("holds every amount until the currency is confirmed", () => {
    const p = plan(rows(), { currency: null });
    const importable = p.rows.filter((r) => r.outcome === "new");
    expect(importable.length).toBeGreaterThan(0);
    for (const r of importable) {
      expect(r.financial).toBe("pending_currency");
      expect(r.summary).toBeNull();
    }
    expect(p.totals).toBeNull();
    const payload = toApplyPayload(p, { name: "f.xlsx", sha256: "a".repeat(64) });
    expect(payload.confirmed_currency).toBeNull();
    expect(payload.rows.every((r) => r.summary === null)).toBe(true);
  });

  it("preserves negative balances and never derives cancelled/no-show balances", () => {
    const p = plan(rows());
    expect(byId(p, "FX0002")[0]!.summary).toEqual({
      sourceStatus: "Confirmado",
      totalMinor: "30000",
      paidMinor: "35000",
      reportedBalanceMinor: "-5000",
    });
    // Cancelled: total 500, paid 100, reported balance 0 -> stays 0 (not 400, not -100).
    expect(byId(p, "FX0003")[0]!.summary).toEqual({
      sourceStatus: "Cancelado",
      totalMinor: "50000",
      paidMinor: "10000",
      reportedBalanceMinor: "0",
    });
    // A missing reported balance stays missing.
    const blank = standardRows("2028-03-01", "FX").slice(3, 4);
    blank[0] = { ...blank[0]!, balance: null };
    const q = plan(parse(blank));
    expect(q.rows[0]!.summary!.reportedBalanceMinor).toBeNull();
  });

  it("quarantines amounts with more decimals than the confirmed currency allows", () => {
    const r = standardRows("2028-03-01", "FX").slice(0, 1);
    r[0] = { ...r[0]!, total: "10.123" };
    expect(plan(parse(r)).rows[0]!.reasons.map((i) => i.code)).toContain("invalid_amount");
    const s = standardRows("2028-03-01", "FX").slice(0, 1);
    s[0] = { ...s[0]!, paid: "1.234,50" };
    expect(plan(parse(s)).rows[0]!.outcome).toBe("quarantined");
  });

  it("totals the confirmed currency exactly with integers", () => {
    const p = plan(rows());
    expect(p.totals).toMatchObject({ currency: "USD", rows: 5 });
    // 240 + 300 + 500 + 120 + 260 = 1420.00
    expect(p.totals!.totalMinor).toBe("142000");
    // 140 - 50 + 0 + 120 + 260 = 470.00
    expect(p.totals!.reportedBalanceMinor).toBe("47000");
  });
});

describe("physical room column", () => {
  // Fictional property: numeric codes across two types, plus a non-numeric code.
  const ROOM_TYPES = [
    {
      id: "t-std",
      code: "STD",
      name: "Habitación Estándar",
      maxOccupancy: 2,
      rooms: [
        { id: "r-2", code: "2", name: "Estándar 2" },
        { id: "r-3", code: "3", name: "Estándar 3" },
      ],
    },
    {
      id: "t-sup",
      code: "SUP",
      name: "Superior",
      maxOccupancy: 4,
      rooms: [
        { id: "r-1", code: "1", name: "Superior 1" },
        { id: "r-5", code: "5", name: "Superior 5" },
      ],
    },
    {
      id: "t-cab",
      code: "CAB",
      name: "Cabina",
      maxOccupancy: 4,
      rooms: [{ id: "r-c1", code: "C1", name: "Cabina C1" }],
    },
  ];
  const base: FixtureRow = {
    name: "Huésped Ficticio Habitaciones",
    id: "RM1",
    arrival: "01/03/2028",
    departure: "03/03/2028",
    nights: "2",
    adults: "2",
    children: "0",
    status: "Confirmado",
    category: "Superior",
    total: 100,
    paid: 0,
    balance: 100,
  };
  const parseRooms = (rows: FixtureRow[]) => {
    const result = parseCloudbedsSheet([[...ROOM_FIXTURE_HEADERS], ...rows.map(toCellsWithRooms)]);
    if (result.status !== "ok") throw new Error(result.message);
    return result;
  };
  const planRooms = (rows: FixtureRow[]) => plan(parseRooms(rows).rows, { roomTypes: ROOM_TYPES });

  it("parses labels by their last integer and treats N/A or empty as no room", () => {
    expect(parseRoomLabels("EST(2)")).toEqual([{ label: "EST(2)", number: "2" }]);
    expect(parseRoomLabels("SUP 5, Suite Deluxe 14")).toEqual([
      { label: "SUP 5", number: "5" },
      { label: "Suite Deluxe 14", number: "14" },
    ]);
    expect(parseRoomLabels("Habitación 07")).toEqual([{ label: "Habitación 07", number: "7" }]);
    expect(parseRoomLabels("Jardín")).toEqual([{ label: "Jardín", number: null }]);
    expect(parseRoomLabels("N/A")).toBeNull();
    expect(parseRoomLabels("  ")).toBeNull();
    expect(parseRoomLabels(null)).toBeNull();
  });

  it("splits guests round-robin with at least one adult per room", () => {
    expect(splitOccupants(6, 0, 2)).toEqual([
      { adults: 3, children: 0 },
      { adults: 3, children: 0 },
    ]);
    // Each child goes to the room with the fewest guests so far (lowest index on ties).
    expect(splitOccupants(3, 2, 2)).toEqual([
      { adults: 2, children: 1 },
      { adults: 1, children: 1 },
    ]);
    expect(splitOccupants(3, 1, 2)).toEqual([
      { adults: 2, children: 0 },
      { adults: 1, children: 1 },
    ]);
    expect(splitOccupants(2, 1, 1)).toEqual([{ adults: 2, children: 1 }]);
    expect(splitOccupants(1, 3, 2)).toBeNull();
  });

  it("reads the optional column, keeps it out of extra headers and hashes it", () => {
    const result = parseRooms([{ ...base, rooms: "SUP 5" }]);
    expect(result.extraHeaders).toEqual([]);
    const row = result.rows[0]!;
    expect(row.text.rooms).toBe("SUP 5");
    expect(row.roomLabels).toEqual([{ label: "SUP 5", number: "5" }]);
    expect(row.rowHash).not.toBe(parse([base])[0]!.rowHash);
  });

  it("keeps the 16-column hash and plan unchanged when the column is absent", () => {
    const row = parse([base])[0]!;
    expect(row.text).not.toHaveProperty("rooms");
    expect(row.roomLabels).toBeNull();
    const ordered = CLOUDBEDS_COLUMNS.map((c) => row.text[c.key]);
    expect(row.rowHash).toBe(createHash("sha256").update(JSON.stringify(ordered)).digest("hex"));
    const p = plan([row], { roomTypes: ROOM_TYPES });
    expect(p.rows[0]!.booking!.items).toEqual([
      {
        roomTypeId: "t-sup",
        roomTypeName: "Superior",
        roomId: null,
        roomCode: null,
        sourceLabel: null,
        adults: 2,
        children: 0,
      },
    ]);
    expect(p.counts.withRooms).toBe(0);
  });

  it("derives room types from rooms, resolving combined categories, and splits occupants", () => {
    const p = planRooms([
      { ...base, rooms: "SUP(1)" },
      {
        ...base,
        id: "RM2",
        category: "Habitación Estándar, Superior",
        adults: "3",
        children: "1",
        rooms: "EST(2), SUP 5",
      },
      {
        ...base,
        id: "RM3",
        category: "Superior (Paquete de Hospedaje y Tour)",
        rooms: "Cabina C1",
      },
      { ...base, id: "RM4", category: "Habitación Estándar, Superior", rooms: "N/A" },
    ]);
    const one = byId(p, "RM1")[0]!;
    expect(one.outcome).toBe("new");
    expect(one.booking!.items).toMatchObject([{ roomId: "r-1", roomTypeId: "t-sup", adults: 2 }]);
    expect(one.booking!.autoSplit).toBe(false);
    const two = byId(p, "RM2")[0]!;
    expect(two.outcome).toBe("new");
    expect(two.booking!.items).toMatchObject([
      { roomId: "r-2", roomTypeId: "t-std", adults: 2, children: 0 },
      { roomId: "r-5", roomTypeId: "t-sup", adults: 1, children: 1 },
    ]);
    expect(two.booking!.autoSplit).toBe(true);
    expect(two.booking!.notes).toContain(
      "Ocupación repartida automáticamente entre 2 habitaciones",
    );
    expect(two.booking!.notes).toContain("Categoría de origen: Habitación Estándar, Superior.");
    expect(byId(p, "RM3")[0]!.booking!.items[0]!.roomId).toBe("r-c1");
    // N/A falls back to the category, which stays combined and quarantined.
    expect(byId(p, "RM4")[0]!.reasons.map((r) => r.code)).toContain("combined_category");
    expect(p.counts.withRooms).toBe(3);
    // The category summary lists only categories the plan still relies on.
    expect(p.categories.map((c) => c.label)).toEqual(["Habitación Estándar, Superior"]);

    const payload = toApplyPayload(p, { name: "f.xlsx", sha256: "0".repeat(64) });
    const applied = payload.rows.find((r) => r.source_id === "RM2")!;
    expect(applied.booking!.items).toEqual([
      { room_type_id: "t-std", room_id: "r-2", adults: 2, children: 0 },
      { room_type_id: "t-sup", room_id: "r-5", adults: 1, children: 1 },
    ]);
    expect(applied.source_data.rooms).toBe("EST(2), SUP 5");
  });

  it("quarantines unknown, unnumbered, repeated and over-capacity rooms", () => {
    const p = planRooms([
      { ...base, id: "Q1", rooms: "SUP 9" },
      { ...base, id: "Q2", rooms: "Jardín" },
      { ...base, id: "Q3", rooms: "SUP 5, SUP(5)" },
      { ...base, id: "Q4", adults: "1", children: "1", rooms: "EST(2), EST(3)" },
      { ...base, id: "Q5", adults: "3", rooms: "EST(2)" },
    ]);
    const code = (id: string) => byId(p, id)[0]!.reasons.map((r) => r.code);
    expect(code("Q1")).toContain("unknown_room");
    expect(code("Q2")).toContain("unknown_room");
    expect(code("Q3")).toContain("repeated_room");
    expect(code("Q4")).toContain("rooms_exceed_adults");
    expect(code("Q5")).toContain("occupancy_exceeded");
    expect(p.rows.every((r) => r.outcome === "quarantined")).toBe(true);
  });

  it("refuses a label matching more than one room", () => {
    const types = [
      { ...ROOM_TYPES[0]!, rooms: [{ id: "a", code: "4", name: "Estándar 4" }] },
      { ...ROOM_TYPES[1]!, rooms: [{ id: "b", code: "04", name: "Superior 04" }] },
    ];
    const p = plan(parseRooms([{ ...base, rooms: "Habitación 4" }]).rows, { roomTypes: types });
    expect(p.rows[0]!.reasons.map((r) => r.code)).toContain("ambiguous_room");
    // An exact code match is not ambiguous.
    const exact = plan(parseRooms([{ ...base, rooms: "04" }]).rows, { roomTypes: types });
    expect(exact.rows[0]!.booking!.items[0]!.roomId).toBe("b");
  });
});

describe("updates from a newer export (pure)", () => {
  const types = [
    {
      id: "t-g",
      code: "GRP",
      name: "Grupo",
      maxOccupancy: 4,
      rooms: Array.from({ length: 8 }, (_, i) => ({
        id: `g${i + 1}`,
        code: `${i + 1}`,
        name: `Grupo ${i + 1}`,
      })),
    },
  ];
  const groupRow: FixtureRow = {
    name: "Grupo Ficticio",
    id: "GR1",
    booked: "20/02/2028",
    arrival: "01/03/2028",
    departure: "03/03/2028",
    nights: "2",
    adults: "31",
    children: "0",
    status: "Confirmado",
    category: "Grupo",
    total: 1000,
    paid: 0,
    balance: 1000,
    rooms: "1, 2, 3, 4, 5, 6, 7, 8",
  };
  const parse = (rows: FixtureRow[]) => {
    const r = parseCloudbedsSheet([[...ROOM_FIXTURE_HEADERS], ...rows.map(toCellsWithRooms)]);
    if (r.status !== "ok") throw new Error(r.message);
    return r.rows;
  };

  it("splits 31 adults over 8 rooms and checks capacity per room, not per row", () => {
    expect(splitOccupants(31, 0, 8)!.map((s) => s.adults)).toEqual([4, 4, 4, 4, 4, 4, 4, 3]);
    const parsed = parse([groupRow, { ...groupRow, id: "GR2", adults: "33" }]);
    expect(parsed[0]!.issues).toEqual([]);
    const p = plan(parsed, { roomTypes: types });
    expect(p.rows[0]!.outcome).toBe("new");
    expect(p.rows[1]!.reasons.map((r) => r.code)).toEqual(["occupancy_exceeded"]);
    // Without rooms the single-stay cap of 20 still applies.
    const noRooms = parse([{ ...groupRow, id: "GR3", adults: "21", rooms: "N/A" }]);
    expect(noRooms[0]!.issues.map((i) => i.code)).toContain("occupants_invalid");
    expect(p.latestBookedOn).toBe("2028-02-20");
  });

  it("describes an update as Spanish before -> after changes", () => {
    const [row] = parse([{ ...groupRow, adults: "8", rooms: "1, 2", status: "Checked Out" }]);
    const p = plan([row!], {
      roomTypes: types,
      existing: new Map([["GR1", "0".repeat(64)]]),
      current: new Map([
        [
          "GR1",
          {
            status: "confirmed",
            arrival: "2028-03-01" as LocalDate,
            departure: "2028-03-02" as LocalDate,
            rooms: ["2", "1"],
            adults: 8,
            children: 0,
            guestName: "Grupo Ficticio",
            email: null,
            phone: null,
            amounts: { totalMinor: "100000", paidMinor: "0", balanceMinor: "100000" },
            localModified: true,
          },
        ],
      ]),
    });
    const planned = p.rows[0]!;
    expect(planned.outcome).toBe("update");
    expect(planned.diff).toEqual([
      { field: "status", label: "Estado", before: "Confirmada", after: "Salida registrada" },
      {
        field: "dates",
        label: "Fechas",
        before: "01/03/2028 – 02/03/2028",
        after: "01/03/2028 – 03/03/2028",
      },
    ]);
    expect(planned.reasons.map((r) => r.code)).toEqual(["local_modification"]);
    // The apply payload treats updates as ready and leaves the flag to the database.
    const payload = toApplyPayload(p, { name: "f.xlsx", sha256: "a".repeat(64) });
    expect(payload.rows[0]).toMatchObject({ outcome: "ready", reasons: [] });
    expect(payload.latest_booked_on).toBe("2028-02-20");
  });

  it("resolves a single history type only when every category part names it", () => {
    const t = [
      { id: "s", code: "SUP", name: "Superior", maxOccupancy: 4 },
      { id: "e", code: "EST", name: "Estandar", maxOccupancy: 4 },
    ];
    expect(resolveHistoryType("Superior (Paquete de Hospedaje y Tour)", t, {})?.id).toBe("s");
    expect(resolveHistoryType("Superior (Paquete de Oferta), Superior", t, {})?.id).toBe("s");
    expect(resolveHistoryType("Estandar, Superior", t, {})).toBeNull();
    expect(resolveHistoryType("Villa", t, {})).toBeNull();
  });

  it("formats exact minor units without rounding", () => {
    expect(formatMinor("123456", 2)).toBe("1234.56");
    expect(formatMinor("-5", 2)).toBe("-0.05");
    expect(formatMinor("700", 0)).toBe("700");
    expect(formatMinor(null, 2)).toBe("—");
  });
});
