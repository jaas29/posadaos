// Fictional Cloudbeds reservation-report workbooks for P16 tests. Every name, e-mail,
// phone and reservation number here is invented; no real export is read or copied.
// The writer is a minimal, dependency-free XLSX (stored ZIP + shared strings) so tests can
// build workbooks in memory. CLI: `pnpm exec tsx tests/fixtures/cloudbeds-xlsx.ts <dir>`
// writes the standard fixture set to <dir> (use a directory outside tracked files).
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { crc32 } from "node:zlib";

/** Exact 16 headers of the inspected reservation report, in order (INTEGRATIONS.md §6). */
export const FIXTURE_HEADERS = [
  "Nombre",
  "Correo electrónico",
  "Teléfono",
  "Número de la reserva",
  "Fecha de la reserva",
  "Fecha de llegada",
  "Salida",
  "Número de noches",
  "Adultos",
  "Niños",
  "Estado",
  "Categoría de habitación",
  "Total general",
  "Monto pagado",
  "Saldo pendiente",
  "Fuente",
] as const;

export type Cell = string | number | null;

const xmlEscape = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function columnName(index: number): string {
  let name = "";
  let n = index + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

function zip(files: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const crc = crc32(file.data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt32LE(0, 10); // fixed DOS time/date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(file.data.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(0, 12);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(file.data.length, 20);
    central.writeUInt32LE(file.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, file.data);
    centrals.push(central, name);
    offset += local.length + name.length + file.data.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

/** Builds a one-sheet XLSX. Strings become shared-string (text) cells, numbers numeric cells. */
export function buildWorkbook(rows: Cell[][], sheetName = "Reservas"): Buffer {
  const strings: string[] = [];
  const index = new Map<string, number>();
  const sharedIndex = (value: string) => {
    let i = index.get(value);
    if (i === undefined) {
      i = strings.length;
      strings.push(value);
      index.set(value, i);
    }
    return i;
  };
  const sheetRows = rows
    .map((row, r) => {
      const cells = row
        .map((cell, c) => {
          if (cell === null || cell === undefined) return "";
          const ref = `${columnName(c)}${r + 1}`;
          if (typeof cell === "number") return `<c r="${ref}"><v>${cell}</v></c>`;
          return `<c r="${ref}" t="s"><v>${sharedIndex(cell)}</v></c>`;
        })
        .join("");
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join("");
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const files: Record<string, string> = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook ${ns} xmlns:r="${rel}"><sheets><sheet name="${xmlEscape(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId3" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet ${ns}><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet ${ns}><sheetData>${sheetRows}</sheetData></worksheet>`,
  };
  const shared = strings.map((s) => `<si><t xml:space="preserve">${xmlEscape(s)}</t></si>`);
  files["xl/sharedStrings.xml"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst ${ns} count="${strings.length}" uniqueCount="${strings.length}">${shared.join("")}</sst>`;
  return zip(Object.entries(files).map(([name, data]) => ({ name, data: Buffer.from(data) })));
}

// ---------------------------------------------------------------------------
// Fictional reservation rows
// ---------------------------------------------------------------------------

export interface FixtureRow {
  name: string;
  email?: string;
  phone?: string;
  id: string;
  booked?: string;
  arrival?: string;
  departure?: string;
  nights?: string;
  adults?: string;
  children?: string;
  status: string;
  category: string;
  total?: Cell;
  paid?: Cell;
  balance?: Cell;
  source?: string;
  /** Optional physical-room column ("EST(2)", "SUP 5, SUP 6", "N/A"). */
  rooms?: string;
}

/** Newer export variant: the 16 headers plus the optional physical-room column. */
export const ROOM_FIXTURE_HEADERS = [...FIXTURE_HEADERS, "Nombre o número de habitación"] as const;

/** YYYY-MM-DD -> DD/MM/YYYY (the export's text format). */
export function toSourceDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

function addIsoDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) + days * 86_400_000).toISOString().slice(0, 10);
}

export function toCells(row: FixtureRow): Cell[] {
  return [
    row.name,
    row.email ?? null,
    row.phone ?? null,
    row.id,
    row.booked ?? null,
    row.arrival ?? null,
    row.departure ?? null,
    row.nights ?? null,
    row.adults ?? null,
    row.children ?? null,
    row.status,
    row.category,
    row.total ?? null,
    row.paid ?? null,
    row.balance ?? null,
    row.source ?? null,
  ];
}

export function workbookFromRows(rows: FixtureRow[], headers: readonly string[] = FIXTURE_HEADERS) {
  return buildWorkbook([[...headers], ...rows.map(toCells)]);
}

export function toCellsWithRooms(row: FixtureRow): Cell[] {
  return [...toCells(row), row.rooms ?? null];
}

/** Workbook in the newer export layout, with the physical-room column last. */
export function workbookWithRooms(rows: FixtureRow[]) {
  return buildWorkbook([[...ROOM_FIXTURE_HEADERS], ...rows.map(toCellsWithRooms)]);
}

/**
 * Standard fixture set. `base` is a property-local YYYY-MM-DD far enough in the future that
 * the rows never collide with other tests; `prefix` makes reservation numbers unique per run.
 * Room category labels match the demo property's room-type names.
 */
export function standardRows(base: string, prefix: string): FixtureRow[] {
  const d = (offset: number) => toSourceDate(addIsoDays(base, offset));
  const booked = toSourceDate(addIsoDays(base, -30));
  return [
    {
      name: "Rebeca Ficticia Mora",
      email: "rebeca.mora@example.test",
      phone: "+506 0000 8001",
      id: `${prefix}0001`,
      booked,
      arrival: d(0),
      departure: d(2),
      nights: "2",
      adults: "2",
      children: "0",
      status: "Confirmado",
      category: "Habitación Estándar",
      total: 240,
      paid: 100,
      balance: 140,
      source: "Sitio web",
    },
    {
      // Credit balance (overpaid) must stay negative.
      name: "Tomás Inventado Rojas",
      email: "tomas.rojas@example.test",
      id: `${prefix}0002`,
      booked,
      arrival: d(3),
      departure: d(6),
      nights: "3",
      adults: "2",
      children: "1",
      status: "Confirmado",
      category: "Cabina Familiar",
      total: "300.00",
      paid: "350.00",
      balance: "-50.00",
      source: "Booking.com",
    },
    {
      // Cancelled with total > paid: no debt or refund may be inferred.
      name: "Lucía Supuesta Vargas",
      email: "lucia.vargas@example.test",
      id: `${prefix}0003`,
      booked,
      arrival: d(8),
      departure: d(10),
      nights: "2",
      adults: "1",
      children: "0",
      status: "Cancelado",
      category: "Suite Vista al Volcán",
      total: 500,
      paid: 100,
      balance: 0,
      source: "Expedia",
    },
    {
      name: "Andrés Imaginario Solís",
      id: `${prefix}0004`,
      booked,
      arrival: d(12),
      departure: d(13),
      nights: "1",
      adults: "2",
      children: "0",
      status: "No Show",
      category: "Habitación Estándar",
      total: 120,
      paid: 0,
      balance: 120,
      source: "Teléfono",
    },
    {
      name: "Elena Pendiente Quirós",
      id: `${prefix}0005`,
      booked,
      arrival: d(15),
      departure: d(17),
      nights: "2",
      adults: "2",
      children: "0",
      status: "Confirmación Pendiente",
      category: "Habitación Estándar",
      total: 260,
      paid: 0,
      balance: 260,
      source: "Correo",
    },
    {
      // Combined category label: quarantined, never allocated.
      name: "Grupo Ficticio Jiménez",
      id: `${prefix}0006`,
      booked,
      arrival: d(20),
      departure: d(22),
      nights: "2",
      adults: "4",
      children: "0",
      status: "Confirmado",
      category: "Habitación Estándar, Cabina Familiar",
      total: 600,
      paid: 300,
      balance: 300,
      source: "Sitio web",
    },
    {
      // Unknown category: quarantined.
      name: "Octavio Desconocido Castro",
      id: `${prefix}0007`,
      booked,
      arrival: d(24),
      departure: d(25),
      nights: "1",
      adults: "2",
      children: "0",
      status: "Confirmado",
      category: "Paquete Luna de Miel",
      total: 200,
      paid: 200,
      balance: 0,
      source: "Sitio web",
    },
    {
      // Missing arrival date: quarantined.
      name: "Sofía Sinfecha León",
      id: `${prefix}0008`,
      booked,
      departure: d(27),
      nights: "1",
      adults: "2",
      children: "0",
      status: "Confirmado",
      category: "Habitación Estándar",
      total: 100,
      paid: 0,
      balance: 100,
      source: "Sitio web",
    },
    {
      // Nights disagree with the date interval: quarantined.
      name: "Pablo Noches Herrera",
      id: `${prefix}0009`,
      booked,
      arrival: d(28),
      departure: d(30),
      nights: "5",
      adults: "2",
      children: "0",
      status: "Confirmado",
      category: "Habitación Estándar",
      total: 240,
      paid: 0,
      balance: 240,
      source: "Sitio web",
    },
    {
      // Exact duplicate of the first row: reported once as a duplicate, not imported twice.
      name: "Rebeca Ficticia Mora",
      email: "rebeca.mora@example.test",
      phone: "+506 0000 8001",
      id: `${prefix}0001`,
      booked,
      arrival: d(0),
      departure: d(2),
      nights: "2",
      adults: "2",
      children: "0",
      status: "Confirmado",
      category: "Habitación Estándar",
      total: 240,
      paid: 100,
      balance: 140,
      source: "Sitio web",
    },
  ];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = resolve(process.argv[2] ?? ".");
  mkdirSync(dir, { recursive: true });
  const base = addIsoDays(new Date().toISOString().slice(0, 10), 500);
  writeFileSync(
    resolve(dir, "cloudbeds-ficticio.xlsx"),
    workbookFromRows(standardRows(base, "FX")),
  );
  console.log(`Fixture escrito en ${dir}`);
}
