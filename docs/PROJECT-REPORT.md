# PosadaOS final class project report

## Problem

Small independent hotels depend on property management systems (PMSs) for reservations, housekeeping and daily reporting. Commercial systems can carry recurring costs, limit customization and make it difficult to move data or adopt a replacement gradually. A small team needs an affordable system that protects room inventory and supports familiar front-desk work without requiring a full cutover on day one.

## Solution and scope

PosadaOS is an MIT-licensed, installable desktop web application with a Spanish interface for owners and reception staff. It covers reservations and room allocation, check-in and checkout, rates, housekeeping and maintenance, folios, tours and transport, reports and a guest inbox. An export-based migration workflow lets an operator preview and reconcile historical or updated reservations. A hotel can try the system alongside an existing PMS before deciding where to manage bookings.

Next.js and TypeScript serve the UI, server actions and provider callbacks. Supabase Auth identifies staff. PostgreSQL row-level security isolates properties and transactional domain operations enforce room overlap, type capacity and financial consistency. Provider adapters normalize external events and a Node.js worker leases and processes durable jobs. Supabase Cron can invoke a signed, bounded worker tick on Netlify. The [architecture](ARCHITECTURE.md) describes the domain rules, and the [deployment guide](DEPLOY.md) covers the operational split.

## How coding agents were used

Claude Code and Codex worked in parallel Git worktrees under an orchestrator. Tasks named the public interfaces, the files a worker owned, its dependencies and the behavior needed for acceptance. Agents implemented slices, inspected existing patterns, ran scoped checks and reported commits and test results. Integration runs exercised the combined application and exposed problems that individual slices could miss. [Prompts and working examples](PROMPTS.md)

For example, a synthetic hotel-day test composed import and reconciliation, reservation operations, a folio, a stay transition and room turnover through the public business interfaces. Integration checks also exercised concurrent reservation writes, property isolation, duplicate events and recovery. This approach made claims reviewable through observable behavior and reproducible test commands.

## What changed in v1.1.0

The guest can book in Spanish or English using prices calculated from the same rates and transactional inventory rules the front desk uses. The owner enables the page, and reception can confirm requests. SMTP test sends expose queue and delivery status. The online worker processes durable jobs without a dedicated always-running server. A switch-day review compares incoming test-channel reservations against imported stays so staff can resolve ambiguous matches before a migration. [Release notes](RELEASE-v1.1.0.md)

## Product AI

The application assistant is suggestion-only. It reads selected hotel facts, reservations, folios, reports and tasks through tools authorized for the signed-in user. It can draft a guest reply or prefill a booking or cleaning-task form. Staff review the suggestion and submit the ordinary form independently. The business operation rechecks access, current data, prices and availability.

Grounding checks compare claims against the relevant tool results. For money, they check currency and exact minor units against cited facts from the relevant record. Unsupported details can be withheld or flagged for review. These checks are fallible, and the model can still invent details. Guest messages are treated as untrusted data. The assistant has no tools to send messages, change rates, settle charges, book stays or create tasks. A transactional rolling quota limits inference requests per property.

## Evaluation

The 2026-11-26 clean-install rehearsal used a fresh open-source export, a disposable local Supabase stack and fictional data. The [release report](RELEASE-v1.0.0.md) records exact commands, timings and environment.

| Command | Result |
| --- | --- |
| `pnpm check` | Formatting, lint and types passed. 419 unit tests passed and 1 internal export-policy case was skipped. |
| `pnpm test:integration` | 291 passed and 7 blank-database cases were skipped in the seeded run. |
| First-run integration with `POSADA_TEST_FIRST_RUN=1` | 8 passed on a freshly migrated database without seed data. |
| First-run browser test with `POSADA_TEST_FIRST_RUN=1` | 1 passed. The installer created the first owner and property and signed in. |
| `pnpm test:e2e` | 98 passed and 1 blank-database case was skipped in the seeded run. |
| `pnpm eval:assistant` | 37/37 passed with the deterministic offline provider. |
| `pnpm db:lint` and `pnpm build` | Schema lint and production build passed. |

The offline assistant evaluation uses deterministic fixtures to exercise input boundaries, tool decisions and output checks without paid inference. A Nov 6 model evaluation passed 154/160 checks on an earlier implementation. Evaluation of the updated assistant with a real model and pilot data remains open.

## What the evidence covers

| Evidence | Scope |
| --- | --- |
| Implemented for local use | Desk, inventory, rates, direct booking, operations, ledger, reports, roles, experiences, file import and the suggestion-only assistant. |
| Tested with local infrastructure | Database transactions, duplicate event handling, the signed worker route and a local SMTP mail catcher. |
| Simulated or sandboxed | Hosted checkout and refunds, OTA fakes, WhatsApp fakes, Nestiz test mode and the Aiosell shared sandbox. |
| Open | Staff trial, hosted verification on each installation, real payment collection, live distribution and account-specific message delivery. |

Reservation exports leave some room moves and multi-room stays ambiguous. Imported balances require explicit reconciliation. Direct booking uses CRC and payment on arrival. Fiscal invoicing and a dedicated CRM are outside the release. [Roadmap](ROADMAP.md)

## Lessons learned

- Enforce inventory and access in the database, where concurrent actions meet. Exercise those rules with real PostgreSQL tests.
- Preserve original source IDs, dates and amounts during migration. Keeping source balances separate from the ledger makes unresolved differences visible.
- Design external delivery for retries, duplicate callbacks and the possibility that a timed-out request reached the provider.
- Use ordinary staff forms as the boundary between AI suggestions and business writes. Evaluate grounded answers and permission scope alongside UI behavior.
- Use a separate acceptance record for staff trials, provider tests and release builds. Each gives evidence about a different operating environment.

## Run the demo

Follow the [local installation guide](INSTALL.md). From an installed checkout with local Supabase running, run `pnpm demo:showcase` when available or `pnpm demo:day`, then `pnpm dev`. In slot 0, open <http://127.0.0.1:3100/ingresar> and sign in as `propietaria@demo-volcan.test` with `Demo-Posada-2026`. Open **Hoy**, inspect a booking in **Calendario**, then ask **Asistente** “¿Qué llegadas hay hoy?”. The demo replaces its local database with fictional records and needs no paid model or messaging account.
