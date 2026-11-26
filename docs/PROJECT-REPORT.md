# PosadaOS final class project report

## Problem

Small independent hotels depend on property management systems (PMSs) for reservations, housekeeping and daily reporting. Commercial systems can carry recurring costs, limit customization and make it difficult to move data or adopt a replacement gradually. A small team needs an affordable system that protects room inventory and supports familiar front-desk work without requiring a full cutover on day one.

## Solution and scope

PosadaOS is an MIT-licensed, installable desktop web application with a Spanish interface for owners and reception staff. It covers reservations and room allocation, check-in and checkout, rates, housekeeping and maintenance, folios, tours and transport, reports and a guest inbox. An export-based migration workflow lets an operator preview and reconcile historical or updated reservations. A hotel can try the system alongside an existing PMS before deciding where to manage bookings.

Next.js and TypeScript serve the UI, server actions and provider callbacks. Supabase Auth identifies staff. PostgreSQL row-level security isolates properties and transactional domain operations enforce room overlap, type capacity and financial consistency. Provider adapters normalize external events and a separate Node.js worker can lease and process durable jobs. The [architecture](ARCHITECTURE.md) describes the domain rules, and the [deployment guide](DEPLOY.md) covers the operational split.

## How coding agents were used

Claude Code and Codex worked in parallel Git worktrees under an orchestrator. Tasks named the public interfaces, the files a worker owned, its dependencies and the behavior needed for acceptance. Agents implemented slices, inspected existing patterns, ran scoped checks and reported commits and test results. Integration runs exercised the combined application and exposed problems that individual slices could miss.

For example, a synthetic hotel-day test composed import and reconciliation, reservation operations, a folio, a stay transition and room turnover through the public business interfaces. Integration checks also exercised concurrent reservation writes, property isolation, duplicate events and recovery. This approach made claims reviewable through observable behavior and reproducible test commands.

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

## Real-world pilot

A 14-room family hotel in Costa Rica used PosadaOS as a companion to its existing PMS, importing approximately 8,000 historical reservations from exports. The existing PMS remained the main system. The pilot verified hosted import of real reservation exports, and an operator reviewed the reports against the existing system. Hosted backup and restore were also exercised. The Nov 25 review recorded companion use, with structured reception evaluation still pending.

## What was implemented, simulated and used live

| Evidence | Scope |
| --- | --- |
| Implemented and tested locally | Desk, inventory, rates, operations, ledger, reports, staff access, experiences, file import and suggestion-only assistant. |
| Simulated | Hosted checkout, processor refunds, OTA synchronization and WhatsApp delivery. Email used a local mail catcher. Channel-manager work has separate test-mode evidence. |
| Used in the hosted pilot | Export-based companion workflows and backup and recovery. Live OTA connectivity, real payment collection, verified guest messaging and updated hosted model use remained outside the pilot. |

Provider onboarding and account-specific verification remain open. Fiscal invoicing and a dedicated CRM are outside the current release. Export formats can leave room moves and multi-room stays ambiguous, and imported balances still require explicit reconciliation. The [roadmap](ROADMAP.md) tracks next milestones.

## Lessons learned

- Enforce inventory and access in the database, where concurrent actions meet. Exercise those rules with real PostgreSQL tests.
- Preserve original source IDs, dates and amounts during migration. Keeping source balances separate from the ledger makes unresolved differences visible.
- Design external delivery for retries, duplicate callbacks and the possibility that a timed-out request reached the provider.
- Use ordinary staff forms as the boundary between AI suggestions and business writes. Evaluate grounded answers and permission scope alongside UI behavior.
- Use a separate acceptance record for staff trials, provider tests and release builds. Each gives evidence about a different operating environment.

## Run the demo

Follow the [local installation guide](INSTALL.md). From an installed checkout with local Supabase running, run `pnpm demo:day` and `pnpm dev`. In slot 0, open <http://127.0.0.1:3100/ingresar> and sign in as `propietaria@demo-volcan.test` with `Demo-Posada-2026`. Open **Hoy**, inspect a booking in **Calendario**, then ask **Asistente** “¿Qué llegadas hay hoy?”. The demo replaces its local database with fictional records and needs no paid model or messaging account.
