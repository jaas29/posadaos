# PosadaOS — Owner report definitions (P17, A10)

**Owner:** reporting module (`src/modules/reporting`)
**Code of record:** `calculate.ts` (math), `definitions.ts` (Spanish text the dashboard and P18 show), `supabase/migrations/20261103120000_p17_reports.sql` (fact reader)

Every figure on `/reportes` and in its CSV exports comes from one pure function, `computeReport(facts)`. The SQL function `public.read_report_facts` only selects recorded facts. It never sums money. The definitions below match `definitions.ts`; if you change one, change the other in the same commit.

## Pilot evidence (2026-11-27)

The owner compared hosted pilot reports with Cloudbeds on November 25 and reported no discrepancies in the reviewed scope. The pilot uses periodic reservation exports. Reporting uses the current state of local records, including bookings updated or cancelled through imports. Source price and folio limits still apply. [Pilot evidence](PILOT.md), [repeat-import contract](INTEGRATIONS.md#repeated-exports-cloudbeds-authoritative).

## 1. Scope, dates and permission

- **Permission:** `reports.owner`. Owners have it by default. Reception can get it only through an explicit `membership_grants` row. The SQL function checks it on every call (`PT403` otherwise); the page and the export route also check it before calling.
- **Property:** always the actor's property. A property id from the browser is never trusted.
- **Range:** the form takes `desde` and `hasta` (inclusive) as property-local dates. Internally the range is the nights `[from, to)` with `to = hasta + 1`, from 1 to 366 nights.
- **Operational date (`fecha`):** one property-local date used for arrivals, departures, in-house, readiness and overdue tasks. Defaults to today in the property time zone. The default range is the current local calendar month.
- **Local dates of instants** (ledger `occurred_at`, block `released_at`, cancellation audit events) are converted with the property's IANA time zone. Example: 23:30 on 03-04 in `America/Costa_Rica` is 03-04, although it is 03-05 in UTC.
- **Stays** use `[arrival, departure)`. The departure date is not a night.
- **Sold statuses:** `confirmed`, `in_house`, `checked_out`. `pending` (tentative hold), `cancelled` and `no_show` never count as sold.
- **Money:** integer minor units (`BigInt`) per currency. No figure ever adds two currencies. There is no FX conversion.
- **Rounding:** ADR and RevPAR round half away from zero to a whole minor unit; occupancy rounds half up to 0.01 percentage points. Integer arithmetic only.

### Coverage and source mode (audit integration, 2026-11-07)

The public report service rechecks the property's inventory source. A failed source read returns an
explicit failure; it does not emit a complete report. `MetricReport.inventorySource` is `posadaos`
or `cloudbeds` from that read; pure offline calculations use `unverified` until composed with a
source. The dashboard and assistant label coverage as **local PosadaOS records only**. In companion
mode the dashboard warns that occupancy/revenue do not represent the complete hotel's Cloudbeds
position. Mirror-only stays and balances are excluded rather than combined or counted twice.

Every CSV appends `cobertura` (`registros_locales_sin_espejo_cloudbeds`) and `fuente_inventario`
columns without changing the preceding money columns. Filenames contain `-local-<source>-`, so
source remains visible even in an empty export. Consumers relying on the old exact filename or
column count must accept these additions. Source labels do not turn imported summary balances
into earned room revenue or reconstruct historical payment transactions.

## 2. Inventory and occupancy

| Metric | Definition |
|---|---|
| Active rooms | Rooms with `active = true` now. |
| Blocked room-nights | For each night N in range: the distinct active rooms with an `inventory_blocks` row where `arrival <= N < departure` and the block is either not released or was released on a local date **after** N. A block released before it starts never counts. A block released partway through counts for the nights before the release date. Inactive rooms are ignored. |
| Available room-nights | Sum over nights of (active rooms − rooms blocked that night). |
| Sold room-nights | Number of (stay item, night) pairs with the night in range, for sold reservations. A 2-room reservation counts 2 per night. Stays that cross the range boundary count only their nights inside it. |
| Occupancy | sold ÷ available, shown as a percentage with 2 decimals (basis points = round(sold × 10000 ÷ available)). With 0 available it shows "sin disponibilidad", never 0 %. |
| Pending room-nights | Nights in range of pending reservations whose hold has not expired. For information only. |

## 3. Revenue, ADR, RevPAR

| Metric | Definition |
|---|---|
| Room revenue (per currency) | For each sold night in range: the `room_minor` for that night in the stay item's latest accepted price snapshot (`stay_price_snapshots`, highest `reservation_revision`). `room_minor` includes charges the rate plan marks as *included*. It excludes added charges, per-stay fees, tours and every folio entry. |
| Unpriced room-nights | Sold nights whose stay item has no snapshot, or whose snapshot's nightly dates are not exactly the stay's nights (for example, dates changed without a new quote). They add no revenue and are shown separately. No price is ever guessed. |
| ADR (per currency) | room revenue ÷ priced sold nights in that currency. |
| RevPAR (per currency) | room revenue in that currency ÷ **all** available room-nights in the range. With two currencies, each RevPAR uses the same denominator and they are never added together. |

## 4. Day movement (operational date D)

- **Arrivals:** sold reservations with at least one stay item arriving on D, plus the count of those rooms.
- **Departures:** sold reservations with at least one stay item departing on D. The room shown is the one used on night D − 1.
- **In-house:** sold reservations with a stay item where `arrival <= D < departure`.
- No-shows and cancellations are not arrivals.

## 5. Sources

For each recorded `reservations.source` (Directa, Teléfono, Correo, Sin reserva previa, Booking.com, Expedia, Importación, Otra), the report shows: sold reservations with at least one night in range, their sold nights in range, their room revenue per currency, and the cancellations and no-shows attributed under the rule in §6. Imported reservations keep the `import` source; nothing is re-attributed.

## 6. Cancellations and no-shows

- A reservation counts when its status is `cancelled` or `no_show` and its **first arrival** is in `[from, to)`.
- **Cancellation date:** the local date of the first `reservation.cancel` or `reservation.hold_expired` audit event. Without such an event, the type is "Sin evento registrado" and the date is empty.
- **Same-day cancellation:** cancellation date = first arrival date. It adds zero sold nights.
- **Lost room-nights:** the nights in range of those reservations.
- A cancellation never implies a refund or a fee. Fees appear only if a charge was posted (§7).

## 7. Cash and postings (transaction-date basis)

Entries whose local `occurred_at` date is in the range, per currency. The ledger sign follows P07: charge/tax/refund positive, payment negative, reversal = exact negation of its target.

| Column | Formula |
|---|---|
| Cargos / Impuestos / Ajustes | Sum of entries of that kind plus reversals of that kind, so the values are net of reversals. |
| Cobros recibidos | −(sum of payments), shown as a positive amount. |
| Cobros revertidos | Sum of reversals of payments. |
| Reembolsos | Sum of refunds. |
| Reembolsos revertidos | −(sum of reversals of refunds). |
| Caja neta | cobros − cobros revertidos − reembolsos + reembolsos revertidos. |
| Cargos de cancelación/no-show | Charges and taxes, net of their reversals, on reservations whose current status is cancelled or no-show. This is a subset of the charge/tax columns, not an addition to them. |

This is cash, not earned revenue. Room revenue (§3) is counted by stay date.

## 8. Folio balances

- Scope: reservations in any status with at least one night in range.
- A reservation's balance comes from P07's canonical `private.finance_summary`: for each folio, the sum of **all** its entries, not just those in the range. Positive = guest owes; negative = credit.
- **Unknown** ("desconocido") when the reservation has no folio, has an unreconciled imported summary, or no summary was returned. Unknown balances are listed by reservation code. They are never counted as zero or added to totals.
- Totals are per currency and include known balances only.

## 9. Housekeeping and tasks

- Readiness for each active room on D comes from the P06 seam `private.room_readiness`: out of service, dirty (open turnover need), the latest explicit record, or unknown.
- Open tasks: operations tasks in status `open` or `in_progress`, counted by kind. Overdue = due date before D.

## 10. CSV exports

`/reportes/exportar?tipo=metricas|reservas|saldos&desde=…&hasta=…&fecha=…` uses the same query parser and the same `computeReport` result as the page.

- UTF-8 with BOM, comma separator, CRLF line endings, RFC 4180 quoting. Text cells that start with `= + - @` (other than plain numbers) get a leading `'` so spreadsheets do not run them as formulas.
- Money always has a currency column and the exact integer in `unidades_menores` / `*_minor`. A dot-decimal string is built from that integer by string arithmetic, using the currency's configured scale (`finance_currencies.minor_unit_scale`, or ISO 4217 if none is configured). No floating point.
- `metricas`: long format `seccion,metrica,moneda,valor,unidades_menores,unidad`, starting with the property, range and time zone.
- `reservas`: one row per reservation and revenue currency in range.
- `saldos`: one row per known folio balance, or one `desconocido` row per reservation with an unknown balance.

## 11. Assistant interface (P18)

`createReportingService(client, actor)` provides `ReportingReadService`: `getMetricReport(query)`, `getOperationalSummary(on)` and `explainMetric(metricId)`. The assistant may only explain values these return, quoting the `explainMetric` definitions. It must not compute new figures. The reader is stable/pure SQL: no locks, writes, hold expiry or audit rows.

## 12. Known limitations

- Room activation has no history, so past availability uses today's active rooms. Deactivating a room changes past occupancy.
- Blocks keep only their release time (rule above). Other edits to a block have no history.
- Imports (P16) do not store accepted price snapshots yet, so imported stays show as unpriced until they do.
- Taxes included in `room_minor` are not split out. Room revenue net of tax would need the snapshot components.
- The application has no no-show transition yet; only stored `no_show` statuses are counted.
- Balances are current balances, not balances as of the end of the range.
