# Architecture and domain contracts

PosadaOS is a single Next.js App Router application written in TypeScript. It uses React and a Spanish-language desktop UI for owners and reception staff. Supabase Auth identifies staff and PostgreSQL stores hotel records, enforces property isolation and runs transactional business mutations. A separate Node.js process from the same repository can process durable external jobs.

| Path | Responsibility |
| --- | --- |
| [src/app](../src/app) | Pages, server actions and route handlers. Translate results into Spanish UI states. |
| [src/modules](../src/modules) | Domain services and provider adapters for reservations, rates, operations, finance, experiences, messages, imports, reports and the assistant. |
| [src/contracts](../src/contracts) | Shared dates, money, outcomes and permissions. |
| [src/platform](../src/platform) | Environment and Supabase clients, persistence and generated database types. |
| [src/workers](../src/workers) | Job processing, reconciliation and diagnostics. |
| [supabase/migrations](../supabase/migrations) | Tables, constraints, RLS, and authorized database functions. |
| [tests](../tests) | Unit, real-database integration and browser coverage. |

## Access and mutations

- Each membership associates a Supabase Auth user with a property and a role. Owners administer the property and staff. Reception uses the operations allowed by its permissions.
- Staff requests use user-scoped clients. The server and database enforce property membership and the required permission. RLS protects direct reads and writes. Test elevated actions and cross-property access using the two fictional properties.
- Keep business writes in the relevant module API. Carry the authenticated actor, property, expected revision and idempotency identifiers where applicable. In SQL, enforce invariants in the transaction and use narrow grants. Security-definer functions require a fixed search path, qualified objects and explicit access checks.
- Treat configuration failures, permission denials, stale edits, allocation conflicts and pending providers as distinct outcomes. Preserve a correlation ID when staff need to investigate or reconcile a result.

## Reservations and inventory

A reservation can contain multiple stay items. A stay item commits one unit of a room type for a range of nights and can be assigned to physical rooms in segments. Room moves preserve their assignment history.

- Hotel nights are property-local dates with half-open `[arrival, departure)` intervals. Same-day departure and subsequent arrival can share a room. Audit and provider timestamps are UTC instants.
- Prevent overlapping active physical assignments with database constraints. Reserve type capacity for unassigned bookings too. Lock affected property, type and night records in a consistent order and recheck capacity inside the transaction, including simultaneous requests.
- Assignment consumes the existing type commitment. Moves, date changes and cancellations update affected nights atomically. Out-of-service blocks reduce available capacity and expose conflicts for staff resolution.
- A quote proposal leaves inventory unchanged. Keep accepted nightly price and tax snapshots independently of future rate changes. Separate booking and payment lifecycles.
- Route manual mutations, imports and accepted provider events through the reservation module. Preserve confirmed external reservations that cannot be allocated as explicit conflicts. Keep original references and historical lifecycle facts.

## Finance and reporting

- Store signed integer minor units with explicit currency and serialize large integers safely. Separate currencies in reports. Record charges, payments, refunds and adjustments with source references, and correct posted entries with traceable reversals.
- A cancellation only authorizes inventory and status changes. Refunds are separate authorized operations. A browser redirect from checkout is informational. Verified settlement evidence changes the ledger idempotently.
- Imported total, paid and balance values are source evidence. Preserve negative amounts and missing currency. Require currency confirmation and explicit reconciliation before posting opening entries. Imported payments must never initiate new collections or refunds.
- Calculate occupancy against sellable room-nights. Attribute room revenue to stay nights and cash movements to transaction dates. Display currency, date range and coverage, including missing imported pricing. Report calculations are deterministic. Folios and receipts do not provide fiscal invoicing.

## External processing

On a hosted installation, [Supabase Cron can trigger a signed worker tick](DEPLOY.md#11-online-worker). The tick and the long-running worker share the same durable queue and adapter contracts. The tick admits one installation-wide batch at a time and leaves longer provider reconciliation to a separate run.

Normalize provider input behind adapters and keep stable source references. Receivers verify signatures or the documented authentication mechanism, resolve the configured account, persist event identity and acknowledge according to the provider contract. When a business change creates outbound work, enqueue it in the same database transaction. Workers lease jobs, use bounded retries and expose exhausted or unknown outcomes. Reconcile ambiguous sends before retrying and avoid publishing stale inventory revisions.

File uploads use private staging and bounded retention. Preserve source hashes, explicit room mappings, per-row issues, applied revisions and reconciliation lineage. Import reads and writes are scoped to the active property. See [deployment](DEPLOY.md) and [integrations](INTEGRATIONS.md) for operational boundaries.

## Suggestion-only assistant

The assistant receives scoped read tools for authorized facts, arrivals, availability, stays, folios, tasks and reports. Guest messages and imported text are untrusted inputs. Drafts carry supporting records where applicable. Deterministic checks flag unsupported claims, money and currency mismatches, and facts that cannot be confirmed. A transactional property quota limits inference requests before a provider call.

A booking or task proposal can prefill an ordinary form. The staff member submits the form separately and the domain operation revalidates access, prices, revisions and availability. The assistant has no booking, sending, settlement or task-creation tool.
