# Integrations

PosadaOS keeps fixture, staging and live connections distinct. Run tests with fictional data. Missing credentials or unusable configuration surface as unavailable or pending. Enable real delivery or inventory synchronization only after validating routing, signatures, permissions, retries and recovery with the selected account. See [deployment](DEPLOY.md) for callback and worker configuration.

## Booking.com and Expedia

Local connectivity adapters exercise reservations, changes, cancellations, availability, rates, inventory and restrictions against fake servers. Live connections require an approved direct partner relationship or a channel manager account, supported product capabilities and verified mappings to property, room type, rate plan and currency.

Preserve channel reservation IDs and versions. Record delivery before acknowledgement where the provider contract requires it. Reconcile duplicates, reordered events and unknown outcomes. An external confirmation that cannot be allocated goes to the reservation conflict flow for staff review. Verify new bookings, modifications, cancellations, publication and any supported messaging end to end before switching authority.

## Channel manager rehearsals

- **Nestiz (test mode).** Configure `POSADA_NESTIZ_MODE=test`, a dedicated `nz_test_` API key and an enabled account with the matching `POSADA_NESTIZ_ACCOUNT_REF`. Map local room types to test listings and the `standard` rate. A signed webhook can queue bookings and the worker can recover bookings by polling. The worker publishes changed rates and restrictions and mirrors eligible direct stays and room blocks. **Canales → Nestiz** shows mappings, mirror preparation, jobs and conflicts. Test mode simulates the OTA platforms.
- **Aiosell (shared sandbox).** Configure `POSADA_AIOSELL_MODE=sandbox`, `POSADA_AIOSELL_HOTEL_CODE=sandbox-pms` and the sandbox credential in `POSADA_AIOSELL_BASIC_AUTH`. The connector allows one enabled fictional property, discards guest and card data in shared-sandbox callbacks, and rejects production routing. Map the sandbox room and rate products in **Canales → Aiosell**. Use fictional availability, rates and restrictions. The periodic recovery pull covers recent deliveries. Verify delivery completeness separately.
- **Run locally.** `pnpm test:integration tests/integration/nestiz.test.ts tests/integration/aiosell.test.ts tests/integration/channel-switch-score.test.ts` exercises the flows using the disposable local DB and test fixtures. The public export omits workstation-specific manual smoke scripts.

### Switch-day matching

Import and reconcile the latest reservation file, then open the provider's **Ventana de cambio** as owner. Preview queued or conflicting deliveries and begin a window with a reason. A unique safe match requires the normalized full name, matching dates and room types, compatible source and agreement on the additional evidence both records supply. An ambiguous match or unlinked cancellation waits for review. The owner can link, create through the ordinary availability checks, or dismiss a confirmed cancellation with a reason. Linking keeps the local stay and adds the provider reference. Reconcile the reviewed counts against the provider delivery before closing the window. Nestiz mirror preparation is a separate step after the window closes.

## Payments

The simulated hosted checkout exercises correlation, signed callbacks, idempotent settlement and refunds in local development. A production processor must support hosted or tokenized payment, signed settlement evidence, refund tracking and reconciliation. Store amount in minor units and an explicit currency, plus attempt and processor references. Card numbers and security codes belong on the processor's hosted page and must stay outside PosadaOS, its logs and model context.

Validate duplicate and reordered events, mismatched amount or currency, expired links and unknown outcomes. Treat checkout redirects as informational. Staff must initiate refunds through an authorized workflow. Local simulation moves no money.

## Guest messaging

| Channel | Contract and prerequisites |
| --- | --- |
| Email | Local SMTP uses the slot's mail catcher. For live outbound delivery, configure a verified sender and SMTP account. See [Gmail SMTP](DEPLOY.md#email-with-gmail-smtp). An inbound provider or relay sends the signed JSON contract to `/api/canales/correo/entrante` with its HMAC-SHA256 `X-Posada-Signature` header. |
| WhatsApp | Local tests use a fake Graph API. A real account requires WhatsApp Business Cloud API credentials, the approved phone-number ID and callback verification. `/api/canales/whatsapp` validates the challenge and verifies `X-Hub-Signature-256` on incoming events. Confirm consent, usable templates and the account's permitted messaging windows. |
| OTA inbox | Booking.com and Expedia messaging require access to the relevant product capability. Keep OTA message and reservation references and verify allowed send/reply behaviors against the account. |

Channel accounts must be enabled and matched to the correct property. Keep templates, delivery receipts and guest consent scoped to the channel. The assistant can draft a reply. An authorized staff member sends it.

## Cloudbeds reservation exports

Use **Importar** to upload a supported reservation XLSX export, validate the preview, map room types and any physical room labels, and apply after checking errors and warnings. Split large date ranges into separate files to stay within 5,000 rows and 1 MB per file. The preview and reconciliation screens show unresolved rows. Notes, transaction and invoice exports are outside the current reservation import.

- Keep source reservation IDs, original category and room evidence, file and row fingerprints, and the history of applied changes. Identical input is idempotent. Newer exports update changed imported bookings. Omitted rows and PosadaOS-only bookings are left alone.
- Newer cancellation or no-show evidence can release inventory even when source room labels are unusable. Preserve the original room evidence and recorded history. Quarantine ambiguous committing assignments, possible room moves and unknown mappings for review.
- Source balances are reconciliation evidence. Preserve negative values and missing currency. Require a confirmed currency and explicit reconciliation to post opening entries. Imports do not charge or refund guests.
- Check the export data date displayed on the desk and calendar. Establish which PMS owns bookings during a companion rollout. File imports do not send changes back upstream.

### Workbook contract

The reservation workbook identifies each row with a stable text `Número de la reserva`. Supported columns include guest contact fields, booking/arrival/departure dates, nights, occupancy, status, room category, total/paid/balance and source. Dates are local values in `DD/MM/YYYY` text form. An invalid header set or unrecognized status produces preview issues for review.

`Nombre o número de habitación` is an optional header. Empty and `N/A` rows use the category-based path. Given physical-room labels, the importer matches each label to one active room and derives the room type from that room. Multiple physical rooms produce multiple stay items, with derived occupancy distribution surfaced for review. This file does not describe per-room occupant counts or room-move dates.

### Optional API companion

An optional read-only Cloudbeds API companion path is separate from file imports. It is off by default and has a loopback fake for tests. Live use requires an authorized account and explicit configuration. The companion mode limits local selling and quotes and labels partial report coverage.

## Model provider

The local assistant uses a deterministic fixture provider for demo properties. A real Anthropic provider requires a server-only `ANTHROPIC_API_KEY`, a configured model and approved handling of hotel data. Review the provider's terms, access scope and spend controls before enabling it. The property quota counts requests. Set a separate provider-side budget if needed. See the [assistant architecture](ARCHITECTURE.md#suggestion-only-assistant).

## Live verification

Exercise confirmed and invalid callbacks, role restrictions, retry and recovery, expired leases and cross-property routing in staging. Reconcile the first approved live operation against both systems and record the result separately from simulation evidence. When deliveries are ambiguous, verify provider state before retrying.
