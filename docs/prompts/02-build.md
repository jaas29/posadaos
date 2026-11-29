# P01–P20 build

[Prompt archive](../PROMPTS.md)

Worktree assignments for the first installable build, with the worker’s verification evidence.

The [earlier archive](earlier-archive.md) preserves the planning handoff, the first round of follow-ups, and the November 5–9 owner prompts for this period.

## 2026-10-30 · P02 dispatched brief

Coordinator → worker · Dispatch preserved in transcript · prompt · Evidence — commit `901d17b`

```text
# P02 — Inventory and reservation mutations

Dependency: VERIFIED integrated P01 `1dabaf2`, frozen P02/P03 contracts `3267597`; start from the current main commit supplied in the live Dispatch. Coordinator mailbox: `[runtime ID]`.

Read AGENTS.md, PLAN sections 1–3, TASKS P02, STATUS, ARCHITECTURE, ACCEPTANCE A01/A02/A17 and `docs/decisions/P02-P03-boundary.md`. Inspect existing application/scripts; build on them. Use configured model defaults. One task in this isolated worktree; no helpers or additional launches needed.

Target: complete inventory-safe reservation operations in `src/modules/reservations/**` with real database evidence. Keep create/detail/calendar compatible and implement the exact optional workspace operations defined in `src/contracts/reservations.ts`: change, cancel, assign, search; provide segment detail for room moves. Coordinate any shared signature change before editing it.

Owned files: reservation module and its tests; new reservation/inventory SQL migrations in `supabase/migrations/` and `src/platform/supabase/database.types.ts` are explicitly delegated to you alone for this wave. Add new domain-specific tests under `tests/integration/` and unit tests as appropriate. You may adapt integration cleanup helpers for newly introduced tables. Do not edit the applied P01 migration, contracts, auth/access, app/UI routes, shared layout/UI, manifests/lockfiles, CI, env conventions, seed definitions, STATUS or discovery. Propose necessary shared changes through ask and continue independent work.

Change and invariants:

- Multi-room stays; assigned/unassigned type commitments; local `[arrival,departure)` dates; physical exclusion and type capacity in one transaction with ordered locking; no double consumption after assignment/moves.
- Full-item changes, cancellation and room moves preserve source IDs/history and existing financial/rate evidence; no refund on cancel. Require expected revisions and durable idempotency, including replay after revision changes.
- Keep cached capacity/blocked values consistent with active rooms and dated out-of-service blocks. Provide a narrow inventory block primitive future operations can call; conflicts with stays require explicit human resolution, not silent cancellation.
- Cover supported pending/confirmed lifecycle inventory effects and expiring holds/release recovery with public operations and meaningful tests. Ask about needed hold/transition APIs; do not silently omit A02 hold expiry or claim nonexistent jobs run. P04 owns the full guest check-in/out workflow; P13 owns durable jobs.
- Search by supported code/name/contact and filters through the public service, scoped by actor/property; bounded output with hasMore. Never write another feature's tables directly or route staff operations through a privileged Supabase key.
- No real hotel records, Cloudbeds workbook, providers, paid services or live operations. Rates/tax implementation is P05; no fabricated quote/financial totals.

Environment: run `pnpm install --frozen-lockfile`, `pnpm setup:local --slot 2`. Own only project `posada-slot-2`, app 3102/API 55041/DB 55042. Use repository wrappers; no migration/reset against main slot 0, bootstrap slot 1 or P03 slot 3. Wait for any Orca setup to succeed before checks; no setup hook is configured, so explicitly install. The laptop has limited disk/memory; keep disabled services disabled and ask before extra infrastructure.

Observable acceptance: real user-scoped module journeys for create/change/cancel/assign/move/search; simultaneous last-unit and conflicting mutations; same-key retries/different payload conflict; stale revision; same-day turnover; cross-year/local time; unassigned capacity; blocks; hold expiry/recovery; multi-item rollback with no partial inventory/guests/folio/audit; RLS/direct-write and cross-property denials. Run relevant tests first, `pnpm db:lint`, `pnpm db:types`, `pnpm check`, integration checks and build. Be explicit about uncovered A01/A02 cases; test doubles are not database evidence.

Commit finished work to your task branch, no self-merge. Report `docs/reports/P02.md`: task/authoritative Dispatch, commit, files, exact commands/results, acceptance coverage/gaps, environment, mode (local synthetic), migration/shared decisions, limitations and next actions. Follow the live preamble for ask/check/heartbeat and one succeeded/failed worker_done. Check follow-ups before completing; after worker_done end the turn and idle for coordinator reuse/release.

Exact launch baseline: [identifier or secret] on main.
```

## 2026-10-30 · P07 dispatched brief

Coordinator → worker · Dispatch preserved in transcript · prompt

```text
# P07 — Folios and traceable financial ledger (next ready wave)

Start only on the coordinator-supplied verified integration commit and assigned isolated slot. Dependency P01/Money/Actor is satisfied; coordinator reviews the P02/P03 integration state before placement. This prepared brief does not launch a worker or grant lifecycle authority.

Read AGENTS, PLAN §1–3, STATUS, TASKS P07, ARCHITECTURE §5/§6/§8 and ACCEPTANCE A08/A17. Inspect the existing folio/entry tables, Money/Actor/OperationResult and actual scripts. Propose concrete public finance operations and any permission/schema changes through ask before editing shared contracts. Use ordinary user-scoped module calls; never universal service-role bypass.

Target `src/modules/finance/**`, a Spanish `/folios`/reservation-folio route slice, deterministic tests and a report. The live Dispatch must explicitly name any delegated new finance migration/generated-type change and its single owner. No reservation-domain implementation, other feature internals, shared layout/auth/manifests, contracts, STATUS or discovery edits without coordination. Use the reservation public interface for reservation state; finances never cancel bookings or reallocate inventory directly.

Required behavior:

- Currency-specific folios; integer minor units/JSON-safe strings end to end, including bigint values beyond Number.MAX_SAFE_INTEGER. No binary floating point, implicit FX or summing currencies.
- Charges, taxes, cash/bank/manual external payment records, deposits, adjustments, refund records and exact balances, with original actor/source/reference/time. Provider collection/refund requests and verified processor outcomes belong to P08; this task must not claim a live provider.
- Append-only entries, durable idempotency, traceable reversals/adjustments with reason and owner/elevated permission. Deny direct mutation/deletion and cross-property linkage. Refunding and cancelling are independent operations.
- Imported summary total/paid/reported balance remain separate source evidence pending currency/reconciliation; no automatic posting or collection from the 16-header report. Preserve negative and cancelled/no-show exceptions; never invent entries to reconcile.
- Public interface results distinguish permission denied, validation, duplicate/reused key, missing folio, database failure and pending provider. Spanish normal forms deliberately submit writes; AI has no financial write tool.

Proposed sign convention for coordinator confirmation: positive amount increases guest balance owed; charge/tax/refund positive, payment negative, adjustment signed, reversal exact negation of referenced entry in the same property/folio/currency. Display original business meaning as well as signs. Do not use this proposal until the coordinator answers the finance-interface question; record the final convention once.

Useful independent A08 fixture oracle (USD minor units): charges 10,000 + tax 1,300 → owed 11,300; deposit payment 4,000 → 7,300; later payment 8,000 → credit -700; recorded refund 700 → 0. Reversing that refund yields -700 and retains both entries. A CRC folio remains separate. Duplicate submissions must not change any balance twice; a different payload with an existing key conflicts. Extend cases for partial/failed/pending provider amounts without asserting settlement.

Run scoped unit and real database public-interface checks, RLS/elevated/direct-write denial tests, simultaneous idempotent posts/reversals, exact balance oracle, `pnpm db:lint`, generated-type check, `pnpm check`, build and relevant browser journey. Use fictional local records only; never read the real workbook or credentials. Record every uncovered A08 case.

Commit to the task branch; report `docs/reports/P07.md` with task/Dispatch/commit, changed files, exact commands/results, local/provider/live distinction, money/sign conventions, migration/permission decisions and remaining issues. Follow live ask/check/heartbeat/worker_done rules; no self-merge. After one succeeded/failed completion, end turn and idle for coordinator reuse/release.

LIVE ASSIGNMENT: P02/P03 integrated verification passed at [identifier or secret] (30 unit,42 DB,11 browser; one obsolete unavailable-mode case skipped). This same clean worktree is now branch [private branch] at main [identifier or secret]; prior P02 lifecycle is settled, use ONLY the new injected Task/Dispatch. Keep slot 2/project posada-slot-2/API55041/DB55042/app3102, explicitly frozen install/setup and reset/migrate only your slot. Own src/modules/finance/**, src/app/(staff)/folios/**, new finance-prefixed tests and docs/reports/P07.md. SQL proposals belong in docs/proposals/P07-finance.sql, not applied migrations. COORDINATOR is sole writer of actual migrations, generated types, shared contracts and permission names for this wave; ask with SQL/interface proposal and affected callers, continue UI/validation work while waiting. P04 is concurrent in guest/stay files and needs a read-only finance summary plus atomic SQL checkout read seam. Propose these first; no edits to reservation module/shared layout/detail page or manifests. No provider selection/charges/API access; the owner asked to leave account discovery pending. After report follow new live worker_done rules and idle; no helpers.
```

## 2026-10-30 · P03 recovery follow-up

Coordinator → worker · Claude Code · prompt

```text
Coordinator recovery follow-up for your SAME active P03 Task [runtime ID] / Dispatch [runtime ID]: transcript ended with API Error: Connection lost mid-response after typecheck was clean and before calendar refactor. The original agent process is live; continue the existing bounded P03 work from your preserved files. Do not create another task/worktree, restart completed work or send a false completion. Retain the current live preamble lifecycle IDs, read coordinator mail at checkpoints, finish checks/report/commit and worker_done once as instructed. Report a recurring network/usage blocker via the existing Dispatch.
```

## 2026-10-30 · P03 dispatched brief

Coordinator → worker · Orca task spec · prompt · Evidence — commit `679169a`

```text
# P03 — Spanish reservation workspace

Dependency: VERIFIED integrated P01 `1dabaf2`, frozen P02/P03 contracts `3267597`; start from current main supplied by the live Dispatch. Coordinator mailbox: `[runtime ID]`.

Read AGENTS.md, PLAN sections 1–3, TASKS P03, STATUS, ARCHITECTURE, ACCEPTANCE A01/A03/A17 and `docs/decisions/P02-P03-boundary.md`. Inspect the existing UI/application/scripts and extend it. Use configured model defaults. One task in this worktree; no helpers or additional launches needed.

Target: Spanish desktop calendar/list/detail and create/change/cancel/assign/room-move forms using only the reservation public interface. Include multi-room create/edit, range navigation, supported reservation search/filtering, unassigned stays and visible assignment/move controls. No drag-only interactions. Preserve input after conflicts, show stale/current revision outcomes and require deliberate confirmation/reason for destructive changes.

Owned files: `src/app/(staff)/calendario/**`, `src/app/(staff)/reservas/**`, route-local components and UI-specific tests. You may edit `tests/e2e/reservation-journey.spec.ts` and add workspace browser tests. Do not edit reservation-domain implementation, contracts, SQL/migrations, generated types, auth/access, shared staff context/layout/UI, manifests/lockfiles, CI, env conventions, seed, STATUS or discovery. Ask the coordinator for shared changes with affected callers.

Public seam: `createReservationService(client, actor)` remains the module factory. `ReservationService` already has optional `changeReservation`, `cancelReservation`, `assignReservation`, `searchReservations` signatures; P02 implements them separately. Build and test your layer without inventing a second backend. Absent capabilities produce honest Spanish unavailable states; never simulate a successful real mutation. Explicitly labeled test fixtures can prove UI behavior, but report which real end-to-end checks wait for P02 integration. Existing real P01 create/detail/calendar continue working. Read `StayItemDetail.assignments` for segments when present, with compatible P01 fallback. Cancellation never triggers a refund. Preserve history/source, and submit current revision/idempotency/reason through ordinary forms.

No actual pricing exists before P05; do not fabricate money/tax totals or silently treat mock quotes as real. Keep property/role/fictional mode visible. Keyboard labels, focus, understandable Spanish errors and non-drag controls are required. Reuse the current style/primitives and route-local code; no paid calendar license or framework rewrite.

Environment: explicitly `pnpm install --frozen-lockfile`, `pnpm setup:local --slot 3`. Own only project `posada-slot-3`, app 3103/API 55061/DB 55062. Prefer fixtures while P02 is underway; start your own DB when exercising the tracer. Never use/reset main 0, bootstrap 1 or P02 2. Wait for setup before checks. No provider or hotel data, workbook, paid service, outreach or live action.

Observable acceptance: A01/A03 UI layer for multi-room creation, search/detail, selected range/status/unassigned display, visible assign/move/edit/cancel controls; conflicts/stale revision preserve user input; room-move segments render correctly; existing real P01 login/create/calendar/conflict journeys continue to pass. Run relevant browser/component checks plus `pnpm check` and production build. Separate fixture evidence from public-interface real P02 integration, which the coordinator will test after merge. No success labels based only on a busy/idle observation.

Commit on this task branch, no self-merge. Write `docs/reports/P03.md` with task/Dispatch/commit, changed files, exact checks/results, A01/A03 gaps, local mode, shared requests and remaining issues. Follow live preamble ask/check/heartbeat, process follow-ups, send worker_done once with explicit outcome, then end the turn and idle for coordinator reuse/release.

Exact launch baseline: [identifier or secret] on main.
```

## 2026-10-30 · P04 dispatched brief

Coordinator → worker · Orca task spec · prompt · Evidence — commit `52f6c02`

```text
# P04 — Guests and stay lifecycle (next wave)

Start on the coordinator-supplied verified main commit in the assigned isolated slot. P01 is verified; P02/P03 reservation integration must be reviewed before this worker changes their callers. This brief does not start a worker or create lifecycle authority.

Read AGENTS, PLAN §1–3, STATUS, TASKS P04, ARCHITECTURE and ACCEPTANCE A04/A05/A17. Inspect existing Actor, guest/reservation tables and public reservation operations. Propose public guest/lifecycle operations and any shared changes via ask; coordinate the finance summary needed for checkout with P07. No direct writes to another module's tables.

Target: guest search/profile/contact/notes, primary/additional guest associations and stay history, plus Spanish check-in/out controls in the existing reservation workspace. Own guest/stay module files under the reservation module and corresponding route slice only as explicitly named in the live Dispatch. New guest/stay SQL and generated types require single-owner delegation; do not edit P02 operations or shared contracts/auth/layout/manifests without a named decision. Coordinator handles cross-module integration.

Required behavior:

- Search by supported name/contact/reservation reference; stable property-scoped guest IDs and linked stay guests. Updating a guest keeps reservation/financial source evidence intact. Preserve original source IDs and audit changes; do not silently merge different people sharing names/emails. Imported guest deduplication remains conservative and lineage-based.
- Notes/messages are untrusted data and never instructions or new AI permissions. No real guest information, hotel export or workbook in fixtures/reports.
- Check-in validates current reservation state, dates, complete assignment and room preparation/out-of-service state. Unknown readiness creates an explicit decision, never a fabricated clean-room success. P06 owns operations; agree a narrow readiness interface/pending outcome rather than reading its future tables directly.
- Check-out shows currency-specific balance and applies configured settlement/override policy. Unknown finance data cannot silently become zero. P07 integration may be pending: preserve an explicit unavailable/decision state and report which real cases wait for it. Any owner override needs permission and recorded reason; do not assume reception can grant itself exceptions.
- Every stay mutation crosses the reservation module/transaction with actor/property/revision/idempotency. Invalid/repeated transitions return clear Spanish outcomes; no duplicate inventory effects or housekeeping work. Full P06 housekeeping integration remains separately tracked until tested.

Observable A04/A05 evidence: guest search/update/linked history, repeated associations without duplicates, shared-name people remain separate, preserved original evidence, valid/invalid/repeated check-in/out, dirty/out-of-service/unknown readiness, outstanding/credit/unknown balance and owner/reception denial cases. Use the public interfaces and real local database; label any fixture evidence and incomplete P06/P07 integration honestly. Run relevant tests, lint/types/check/build and browser journeys.

Commit on the task branch; report `docs/reports/P04.md` with exact task/Dispatch/commit, files, acceptance/commands/results, local mode, approved interfaces/migrations and remaining integration/access issues. No paid services, provider communication, live guest data or self-merge. Follow live ask/check/heartbeat and one explicit succeeded/failed completion; then end turn and idle for coordinator reuse/release.

LIVE ASSIGNMENT: P02/P03 integrated verification passed at [identifier or secret] (30 unit,42 DB,11 browser; one obsolete unavailable-mode case skipped). This same clean worktree is now branch [private branch] at main [identifier or secret]; prior P03 lifecycle is settled, use ONLY the new injected Task/Dispatch. Keep slot 3/project posada-slot-3/API55061/DB55062/app3103; frozen install/setup and reset/migrate only your slot. Own new src/modules/reservations/guests.ts and stays.ts (and guest/stay-specific internals), public exports in src/modules/reservations/index.ts without changing existing inventory logic, src/app/(staff)/huespedes/**, src/app/(staff)/reservas/[id]/estadia/** and reservation detail page integration, new guest/stay-prefixed tests and docs/reports/P04.md. P07 concurrently owns finance module and /folios UI. SQL proposals go in docs/proposals/P04-guests-stays.sql. COORDINATOR is sole writer of actual migrations, generated types, shared contracts and permission names for this wave; ask with proposed interface/SQL and callers, continue independent UI/validation while waiting. Agree narrow readiness/housekeeping-need and finance checkout seams before touching other module data; missing finance/readiness must not fabricate zero/clean/success. P06 operations is later but a named minimal cross-module foundation may be proposed to coordinator. Preserve original source/history and do not write finance tables. No shared layout/manifests/other P02 implementation edits. the owner asked to leave account discovery pending; use fictional data only. Follow new live lifecycle once and idle; no helpers.
```

## 2026-10-30 · P02

Coordinator → worker · Git dispatch brief · prompt · Evidence — commit `901d17b`

```text
# P02 — Inventory and reservation mutations

Dependency: VERIFIED integrated P01 `1dabaf2`, frozen P02/P03 contracts `3267597`; start from the current main commit supplied in the live Dispatch. Coordinator mailbox: `[runtime ID]`.

Read AGENTS.md, PLAN sections 1–3, TASKS P02, STATUS, ARCHITECTURE, ACCEPTANCE A01/A02/A17 and `docs/decisions/P02-P03-boundary.md`. Inspect existing application/scripts; build on them. Use configured model defaults. One task in this isolated worktree; no helpers or additional launches needed.

Target: complete inventory-safe reservation operations in `src/modules/reservations/**` with real database evidence. Keep create/detail/calendar compatible and implement the exact optional workspace operations defined in `src/contracts/reservations.ts`: change, cancel, assign, search; provide segment detail for room moves. Coordinate any shared signature change before editing it.

Owned files: reservation module and its tests; new reservation/inventory SQL migrations in `supabase/migrations/` and `src/platform/supabase/database.types.ts` are explicitly delegated to you alone for this wave. Add new domain-specific tests under `tests/integration/` and unit tests as appropriate. You may adapt integration cleanup helpers for newly introduced tables. Do not edit the applied P01 migration, contracts, auth/access, app/UI routes, shared layout/UI, manifests/lockfiles, CI, env conventions, seed definitions, STATUS or discovery. Propose necessary shared changes through ask and continue independent work.

Change and invariants:

- Multi-room stays; assigned/unassigned type commitments; local `[arrival,departure)` dates; physical exclusion and type capacity in one transaction with ordered locking; no double consumption after assignment/moves.
- Full-item changes, cancellation and room moves preserve source IDs/history and existing financial/rate evidence; no refund on cancel. Require expected revisions and durable idempotency, including replay after revision changes.
- Keep cached capacity/blocked values consistent with active rooms and dated out-of-service blocks. Provide a narrow inventory block primitive future operations can call; conflicts with stays require explicit human resolution, not silent cancellation.
- Cover supported pending/confirmed lifecycle inventory effects and expiring holds/release recovery with public operations and meaningful tests. Ask about needed hold/transition APIs; do not silently omit A02 hold expiry or claim nonexistent jobs run. P04 owns the full guest check-in/out workflow; P13 owns durable jobs.
- Search by supported code/name/contact and filters through the public service, scoped by actor/property; bounded output with hasMore. Never write another feature's tables directly or route staff operations through a privileged Supabase key.
- No real hotel records, Cloudbeds workbook, providers, paid services or live operations. Rates/tax implementation is P05; no fabricated quote/financial totals.

Environment: run `pnpm install --frozen-lockfile`, `pnpm setup:local --slot 2`. Own only project `posada-slot-2`, app 3102/API 55041/DB 55042. Use repository wrappers; no migration/reset against main slot 0, bootstrap slot 1 or P03 slot 3. Wait for any Orca setup to succeed before checks; no setup hook is configured, so explicitly install. The laptop has limited disk/memory; keep disabled services disabled and ask before extra infrastructure.

Observable acceptance: real user-scoped module journeys for create/change/cancel/assign/move/search; simultaneous last-unit and conflicting mutations; same-key retries/different payload conflict; stale revision; same-day turnover; cross-year/local time; unassigned capacity; blocks; hold expiry/recovery; multi-item rollback with no partial inventory/guests/folio/audit; RLS/direct-write and cross-property denials. Run relevant tests first, `pnpm db:lint`, `pnpm db:types`, `pnpm check`, integration checks and build. Be explicit about uncovered A01/A02 cases; test doubles are not database evidence.

Commit finished work to your task branch, no self-merge. Report `docs/reports/P02.md`: task/authoritative Dispatch, commit, files, exact commands/results, acceptance coverage/gaps, environment, mode (local synthetic), migration/shared decisions, limitations and next actions. Follow the live preamble for ask/check/heartbeat and one succeeded/failed worker_done. Check follow-ups before completing; after worker_done end the turn and idle for coordinator reuse/release.
```

## 2026-10-30 · P03

Coordinator → worker · Git dispatch brief · prompt · Evidence — commit `679169a`

```text
# P03 — Spanish reservation workspace

Dependency: VERIFIED integrated P01 `1dabaf2`, frozen P02/P03 contracts `3267597`; start from current main supplied by the live Dispatch. Coordinator mailbox: `[runtime ID]`.

Read AGENTS.md, PLAN sections 1–3, TASKS P03, STATUS, ARCHITECTURE, ACCEPTANCE A01/A03/A17 and `docs/decisions/P02-P03-boundary.md`. Inspect the existing UI/application/scripts and extend it. Use configured model defaults. One task in this worktree; no helpers or additional launches needed.

Target: Spanish desktop calendar/list/detail and create/change/cancel/assign/room-move forms using only the reservation public interface. Include multi-room create/edit, range navigation, supported reservation search/filtering, unassigned stays and visible assignment/move controls. No drag-only interactions. Preserve input after conflicts, show stale/current revision outcomes and require deliberate confirmation/reason for destructive changes.

Owned files: `src/app/(staff)/calendario/**`, `src/app/(staff)/reservas/**`, route-local components and UI-specific tests. You may edit `tests/e2e/reservation-journey.spec.ts` and add workspace browser tests. Do not edit reservation-domain implementation, contracts, SQL/migrations, generated types, auth/access, shared staff context/layout/UI, manifests/lockfiles, CI, env conventions, seed, STATUS or discovery. Ask the coordinator for shared changes with affected callers.

Public seam: `createReservationService(client, actor)` remains the module factory. `ReservationService` already has optional `changeReservation`, `cancelReservation`, `assignReservation`, `searchReservations` signatures; P02 implements them separately. Build and test your layer without inventing a second backend. Absent capabilities produce honest Spanish unavailable states; never simulate a successful real mutation. Explicitly labeled test fixtures can prove UI behavior, but report which real end-to-end checks wait for P02 integration. Existing real P01 create/detail/calendar continue working. Read `StayItemDetail.assignments` for segments when present, with compatible P01 fallback. Cancellation never triggers a refund. Preserve history/source, and submit current revision/idempotency/reason through ordinary forms.

No actual pricing exists before P05; do not fabricate money/tax totals or silently treat mock quotes as real. Keep property/role/fictional mode visible. Keyboard labels, focus, understandable Spanish errors and non-drag controls are required. Reuse the current style/primitives and route-local code; no paid calendar license or framework rewrite.

Environment: explicitly `pnpm install --frozen-lockfile`, `pnpm setup:local --slot 3`. Own only project `posada-slot-3`, app 3103/API 55061/DB 55062. Prefer fixtures while P02 is underway; start your own DB when exercising the tracer. Never use/reset main 0, bootstrap 1 or P02 2. Wait for setup before checks. No provider or hotel data, workbook, paid service, outreach or live action.

Observable acceptance: A01/A03 UI layer for multi-room creation, search/detail, selected range/status/unassigned display, visible assign/move/edit/cancel controls; conflicts/stale revision preserve user input; room-move segments render correctly; existing real P01 login/create/calendar/conflict journeys continue to pass. Run relevant browser/component checks plus `pnpm check` and production build. Separate fixture evidence from public-interface real P02 integration, which the coordinator will test after merge. No success labels based only on a busy/idle observation.

Commit on this task branch, no self-merge. Write `docs/reports/P03.md` with task/Dispatch/commit, changed files, exact checks/results, A01/A03 gaps, local mode, shared requests and remaining issues. Follow live preamble ask/check/heartbeat, process follow-ups, send worker_done once with explicit outcome, then end the turn and idle for coordinator reuse/release.
```

## 2026-10-30 · P04

Coordinator → worker · Git dispatch brief · prompt · Evidence — commit `52f6c02`

```text
# P04 — Guests and stay lifecycle (next wave)

Start on the coordinator-supplied verified main commit in the assigned isolated slot. P01 is verified; P02/P03 reservation integration must be reviewed before this worker changes their callers. This brief does not start a worker or create lifecycle authority.

Read AGENTS, PLAN §1–3, STATUS, TASKS P04, ARCHITECTURE and ACCEPTANCE A04/A05/A17. Inspect existing Actor, guest/reservation tables and public reservation operations. Propose public guest/lifecycle operations and any shared changes via ask; coordinate the finance summary needed for checkout with P07. No direct writes to another module's tables.

Target: guest search/profile/contact/notes, primary/additional guest associations and stay history, plus Spanish check-in/out controls in the existing reservation workspace. Own guest/stay module files under the reservation module and corresponding route slice only as explicitly named in the live Dispatch. New guest/stay SQL and generated types require single-owner delegation; do not edit P02 operations or shared contracts/auth/layout/manifests without a named decision. Coordinator handles cross-module integration.

Required behavior:

- Search by supported name/contact/reservation reference; stable property-scoped guest IDs and linked stay guests. Updating a guest keeps reservation/financial source evidence intact. Preserve original source IDs and audit changes; do not silently merge different people sharing names/emails. Imported guest deduplication remains conservative and lineage-based.
- Notes/messages are untrusted data and never instructions or new AI permissions. No real guest information, hotel export or workbook in fixtures/reports.
- Check-in validates current reservation state, dates, complete assignment and room preparation/out-of-service state. Unknown readiness creates an explicit decision, never a fabricated clean-room success. P06 owns operations; agree a narrow readiness interface/pending outcome rather than reading its future tables directly.
- Check-out shows currency-specific balance and applies configured settlement/override policy. Unknown finance data cannot silently become zero. P07 integration may be pending: preserve an explicit unavailable/decision state and report which real cases wait for it. Any owner override needs permission and recorded reason; do not assume reception can grant itself exceptions.
- Every stay mutation crosses the reservation module/transaction with actor/property/revision/idempotency. Invalid/repeated transitions return clear Spanish outcomes; no duplicate inventory effects or housekeeping work. Full P06 housekeeping integration remains separately tracked until tested.

Observable A04/A05 evidence: guest search/update/linked history, repeated associations without duplicates, shared-name people remain separate, preserved original evidence, valid/invalid/repeated check-in/out, dirty/out-of-service/unknown readiness, outstanding/credit/unknown balance and owner/reception denial cases. Use the public interfaces and real local database; label any fixture evidence and incomplete P06/P07 integration honestly. Run relevant tests, lint/types/check/build and browser journeys.

Commit on the task branch; report `docs/reports/P04.md` with exact task/Dispatch/commit, files, acceptance/commands/results, local mode, approved interfaces/migrations and remaining integration/access issues. No paid services, provider communication, live guest data or self-merge. Follow live ask/check/heartbeat and one explicit succeeded/failed completion; then end turn and idle for coordinator reuse/release.
```

## 2026-10-30 · P07

Coordinator → worker · Git dispatch brief · prompt

```text
# P07 — Folios and traceable financial ledger (next ready wave)

Start only on the coordinator-supplied verified integration commit and assigned isolated slot. Dependency P01/Money/Actor is satisfied; coordinator reviews the P02/P03 integration state before placement. This prepared brief does not launch a worker or grant lifecycle authority.

Read AGENTS, PLAN §1–3, STATUS, TASKS P07, ARCHITECTURE §5/§6/§8 and ACCEPTANCE A08/A17. Inspect the existing folio/entry tables, Money/Actor/OperationResult and actual scripts. Propose concrete public finance operations and any permission/schema changes through ask before editing shared contracts. Use ordinary user-scoped module calls; never universal service-role bypass.

Target `src/modules/finance/**`, a Spanish `/folios`/reservation-folio route slice, deterministic tests and a report. The live Dispatch must explicitly name any delegated new finance migration/generated-type change and its single owner. No reservation-domain implementation, other feature internals, shared layout/auth/manifests, contracts, STATUS or discovery edits without coordination. Use the reservation public interface for reservation state; finances never cancel bookings or reallocate inventory directly.

Required behavior:

- Currency-specific folios; integer minor units/JSON-safe strings end to end, including bigint values beyond Number.MAX_SAFE_INTEGER. No binary floating point, implicit FX or summing currencies.
- Charges, taxes, cash/bank/manual external payment records, deposits, adjustments, refund records and exact balances, with original actor/source/reference/time. Provider collection/refund requests and verified processor outcomes belong to P08; this task must not claim a live provider.
- Append-only entries, durable idempotency, traceable reversals/adjustments with reason and owner/elevated permission. Deny direct mutation/deletion and cross-property linkage. Refunding and cancelling are independent operations.
- Imported summary total/paid/reported balance remain separate source evidence pending currency/reconciliation; no automatic posting or collection from the 16-header report. Preserve negative and cancelled/no-show exceptions; never invent entries to reconcile.
- Explicit one-summary reconciliation is in P07: owner/elevated `finance.reverse`, reason, confirmed configured currency (must match any source currency), a separately submitted opening amount exactly matching a non-null reported balance, and immutable source lineage. Missing reported balance, unconfigured currency, competing same-currency summaries or a folio with existing entries remains unreconciled for P16 review. Never infer `total - paid`, automatically post, or invent cancellation/no-show debt. An exact zero may be reconciled without a zero ledger row. P16 may call the public finance operation when applying reviewed rows.
- Public interface results distinguish permission denied, validation, duplicate/reused key, missing folio, database failure and pending provider. Spanish normal forms deliberately submit writes; AI has no financial write tool.

Approved sign convention: positive amount increases guest balance owed; charge/tax/refund positive, payment negative, adjustment signed, reversal exact negation of referenced entry in the same property/folio/currency. Display original business meaning as well as signs. Record this convention in module/UI tests and reports.

Useful independent A08 fixture oracle (USD minor units): charges 10,000 + tax 1,300 → owed 11,300; deposit payment 4,000 → 7,300; later payment 8,000 → credit -700; recorded refund 700 → 0. Reversing that refund yields -700 and retains both entries. A CRC folio remains separate. Duplicate submissions must not change any balance twice; a different payload with an existing key conflicts. Extend cases for partial/failed/pending provider amounts without asserting settlement.

Run scoped unit and real database public-interface checks, RLS/elevated/direct-write denial tests, simultaneous idempotent posts/reversals, exact balance oracle, `pnpm db:lint`, generated-type check, `pnpm check`, build and relevant browser journey. Use fictional local records only; never read the real workbook or credentials. Record every uncovered A08 case.

Commit to the task branch; report `docs/reports/P07.md` with task/Dispatch/commit, changed files, exact commands/results, local/provider/live distinction, money/sign conventions, migration/permission decisions and remaining issues. Follow live ask/check/heartbeat/worker_done rules; no self-merge. After one succeeded/failed completion, end turn and idle for coordinator reuse/release.
```

## 2026-11-02 · P13 migration coordination

Coordinator → worker · Claude Code · prompt

```text
Coordinator follow-up: I answered your pending question [runtime ID] with wait-for-migration and sent the explicit-false unreconciled correction in Dispatch [runtime ID]. Please resume the existing P04 Dispatch by checking its inbox, process those replies, and continue only your assigned P04 changes. Do not restart the task or send completion until canonical migration/types are published and your shim is removed and verified.
```

## 2026-11-02 · P05 dispatched brief

Coordinator → worker · Orca task spec · prompt · Evidence — commit `79b283d`

```text
P05 — Dated pricing, quotes and restrictions. Start from verified integrated P02 baseline ff98b5e/main in a new isolated top-level worktree. Read and follow the full committed brief docs/dispatch/P05.md, AGENTS.md, PLAN §1–3, TASKS P05, STATUS, ARCHITECTURE §§3–6, ACCEPTANCE A02/A06/A17 and current scripts. Own only src/modules/rates/**, src/app/(staff)/tarifas/**, rate tests, docs/proposals/P05-rates.sql and docs/reports/P05.md. Feature worker proposes SQL/interfaces; coordinator owns real migrations, generated types, shared contracts, access, reservation code/routes and main status. Validate dated local-night rates, explicit configurable currency/tax/fees, restrictions and occupancy using bigint/minor-unit strings; quotes do not hold inventory; accepted price snapshots require a coordinator-approved atomic reservation seam. No real hotel rates or policy assumptions, provider publication, guest data, paid actions or live writes. Use worktree slot 4, install frozen dependencies and setup local env; do not start a fourth Supabase stack until the coordinator assigns it (slots 0/2/3 currently run). Unit/UI fixture results must be labeled and not claimed as DB acceptance. Commit/report exact results and remaining gaps; no self-merge. Follow live Orca completion rules.
```

## 2026-11-02 · P06 dispatched brief

Coordinator → worker · Orca task spec · prompt · Evidence — commit `6f6e14f`

```text
Read and follow the exact committed worker brief docs/dispatch/P06.md at baseline 0beae76. Implement Spanish operations module/routes for cleaning and maintenance within its owned paths; preserve coordinator ownership of schema/types/contracts/layout. Use only isolated slot 5 and its documented public reservation/stay interfaces. Continue while shared mutation seams are pending; report evidence and gaps honestly.
```

## 2026-11-02 · P10 dispatched brief

Coordinator → worker · Orca task spec · prompt · Evidence — commit `95aea04`

```text
# P10 — Conversation module and staff inbox

**Baseline:** main commit `54c427b` (P01–P06 locally verified; `messages.view` is in the shared permission contract and canonical local schema).
**Dependencies:** verified P01 foundation and integrated P04 guest/stay services (`07896ec`).
**Acceptance:** A12 local foundation only; this task does not satisfy four-channel provider acceptance.

## Read and confirm

Read `AGENTS.md`, PLAN sections 1–3, `docs/TASKS.md` P10, `docs/STATUS.md`, `docs/ARCHITECTURE.md` interfaces, `docs/INTEGRATIONS.md` guest-message boundary, and `docs/ACCEPTANCE.md` A12. Confirm the new isolated worktree and slot 6 before editing. Inspect existing guest/stay services and scripts rather than recreating interfaces.

## Result

Implement a Spanish desktop staff inbox and common conversation module that links a thread to the correct property, guest, and optional stay. Support channel identifiers for email, WhatsApp, Booking.com, and Expedia without implying that any channel is configured. Staff can inspect messages and save/edit drafts. A normal, explicit staff action invokes a typed send boundary; with no configured adapter it returns an honest pending/unavailable outcome and must not record delivery. Keep provider adapters, inbound callbacks, and durable delivery jobs outside P10.

## Owned files

- `src/modules/messaging/**`
- `src/app/(staff)/mensajes/**`
- P10-specific unit/integration/E2E tests
- `docs/proposals/P10-messaging.sql`
- `docs/reports/P10.md`

Do not edit shared migrations, generated database types, contracts, `src/contracts/access.ts`, shared staff navigation/layout, package manifests, or other feature modules. The coordinator owns canonical schema, types, permission contract, and the shared nav link. Request any missing public guest/stay read seam before depending on it; continue independent inbox/draft work while waiting. Use the permission decision in [P10 messaging boundary](../decisions/[identifier or secret].md): `messages.view` for reads and `messages.send` for explicit send/draft controls.

## Domain, security, and integration boundaries

- Keep every thread, message, and draft property scoped; validate that linked guests/stays belong to that same property. Do not expose another property's conversation even when a sender, external ID, or guest reference is invalid.
- Treat message text and attachments as untrusted content. Render safely and never treat messages as agent or application-AI instructions.
- Preserve provider conversation/message IDs, direction, timestamps, delivery/error state and source event identity in the proposed shape where applicable. Propose idempotency for event intake, but do not implement provider callbacks in P10.
- Do not write directly to guest, reservation, stay, folio, or provider tables. Use their public read/service interfaces. Do not add a durable outbox or background worker; P13 owns that boundary.
- A draft is never a sent message. Do not provide a simulator, manual log, WhatsApp deep link, or unconfigured sender that claims bidirectional delivery. Provider absence must be visible in Spanish; no live messages or credentials.
- AI is suggestion-only and outside this task; no model calls or automatic sends.
- Propose SQL in `docs/proposals/P10-messaging.sql`; do not apply it automatically or edit canonical migrations/types. Ask the coordinator for approval before any isolated slot-6 schema rehearsal. Use only fictional data in slot 6 (app 3106, API 55121, DB 55122) after `pnpm setup:local --slot 6`; never touch slots 0–5.

## Observable acceptance

- Unit tests for property/channel/message validation, permission/error mapping, draft state and explicit-send outcomes.
- With coordinator-approved proposal SQL in slot 6, integration checks for thread/guest/stay property isolation, draft create/update, explicit send denial or unavailable status, linked provider identifiers, and duplicate event-key behavior if an event-intake interface is proposed.
- E2E: reception can open a thread, read safely rendered messages and save/edit a draft; an unavailable adapter never displays a successful delivery state. Verify owner/reception permission boundaries and denied access.
- `pnpm check`, `pnpm test:integration`, `pnpm test:e2e`, `pnpm db:lint` and `pnpm build` in the assigned environment, with exact results and mode reported. A proposal rehearsal is not canonical A12 or provider/live acceptance.

Report commit, changed files, acceptance IDs, exact commands/results, environment/slot, shared requests, remaining risks and the explicit no-provider boundary in `docs/reports/P10.md`. Follow the live Orca Task/Dispatch preamble. Commit only the task branch; do not merge or update `docs/STATUS.md`.
```

## 2026-11-02 · P13 dispatched brief

Coordinator → worker · Orca task spec · prompt · Evidence — commit `4bd2c4f`

```text
# P13 — Channel contracts and durable inbox/outbox worker

**Baseline:** verified integrated main `b919846` (P02/P05 interfaces and migrations are integrated; P01–P06 local core is verified).
**Dependencies:** completed/integrated P02 `[runtime ID]` and P05 `[runtime ID]`.
**Acceptance:** durable processing foundation for A02/A14/A15 only. No provider adapter or provider/live acceptance.

## Read and confirm

Read `AGENTS.md`, PLAN sections 1–3, `docs/TASKS.md` P13 and task DAG, `docs/STATUS.md`, `docs/ARCHITECTURE.md` sections 3, 6–8, `docs/INTEGRATIONS.md` channel boundaries and `docs/ACCEPTANCE.md` A02/A14/A15. Confirm the exact worktree/branch and inspect the existing worker/scripts before editing. Use the configured agent model defaults.

## Result

Implement the provider-neutral channel processing seam and a durable worker loop for external inbox/outbox jobs. Define normalized event and delivery envelopes, correlation/idempotency keys, lease/retry state and provider capability/error outcomes. The worker must process work only through injected public domain handlers/adapters, record retryable versus terminal/unknown outcomes, and support safe recovery after a process restart. Outbound inventory work must carry a source revision and must not publish an older snapshot after a newer one exists.

This task is infrastructure only. It does not connect to Booking.com, Expedia, email, WhatsApp, payments or any live provider. It does not claim a simulator is a provider integration. Do not write reservations, rates, messages, folios or provider records directly; normalized adapters call public module interfaces in later tasks.

## Owned files

- `src/modules/channels/**` for provider-neutral channel queue contracts/logic
- `src/workers/**` for the channel worker entry and orchestration
- P13-specific unit tests and integration-test helpers only if no schema apply is needed
- `docs/proposals/P13-channel-jobs.sql` for a proposed inbox/outbox schema
- `docs/proposals/[identifier or secret].md` for proposed shared TypeScript contracts
- `docs/reports/P13.md`

One worker owns this task. Do not edit `src/contracts/**`, canonical migrations, generated database types, permission/access contracts, reservations/rates/messaging modules, `src/platform/**`, shared staff layout, `package.json`, lockfiles, CI, seed data, `docs/STATUS.md`, or another task's files. The coordinator alone owns canonical contracts, SQL migrations, generated types and package/dependency changes. Propose shared changes in the named proposal files and continue independent provider-neutral implementation. No proposal SQL may be applied/compiled in any database until the coordinator reviews and approves the exact commit and environment. Do not start or reset Supabase; slot 6 is actively used by P10 and other slots belong to their owners.

## Processing and safety requirements

- Inbox deduplication keys are scoped by provider/account and provider event/reference/version as appropriate; exact replay is idempotent, conflicting reuse is explicit, and raw payloads are never written to public logs or fixtures.
- Outbox insertion is designed to share the business transaction that creates its work. A timeout/connection loss is an unknown external outcome pending reconciliation, not proof of failure or success.
- Claims are concurrency-safe, have bounded expiring leases, and cannot permit two workers to execute the same active lease. Expired work is recoverable after restart.
- Retry policy is bounded and backoff-based; terminal/exhausted work has an observable failure and a coordinator/operator-owned retry/reconciliation path. Never retry unsafe external effects without idempotency or reconciliation.
- A stale rate/inventory revision is superseded or rejected before dispatch; newer work cannot be overwritten by an older callback/result.
- Missing provider configuration produces an explicit pending/unavailable state. No credentials, paid service, provider account, outreach, live callback, booking, message, charge or refund.
- Preserve task identity, property scope, event lineage, payload version/hash and audit correlation with minimal data exposure. Event text is untrusted input.

## Observable acceptance

- Focused unit tests for dedupe/replay/conflicting keys, claim/lease contention and expiry, bounded retry/backoff, terminal/unknown outcomes, safe restart recovery, stale revision supersession, and provider-unavailable behavior using injected repository/clock/handler interfaces.
- Tests exercise the public P13 module/worker seam; a fake repository proves deterministic logic only and must be labeled unit evidence.
- Do not add a schema auto-apply helper. If real-DB acceptance needs the proposal, stop before any database access and ask the coordinator to review the exact proposal commit and assign a dedicated disposable slot. Report DB-dependent checks as pending until that gate is satisfied.
- Run relevant unit checks, `pnpm check`, and `pnpm build`; report exact commands/results. Do not claim `db:lint`, integration DB, provider-test or live evidence if not run.

Commit to the task branch; do not merge or edit `docs/STATUS.md`. Report exact task/Dispatch, commit, changed files, acceptance IDs/commands/results, local-only mode, proposal contents, remaining shared changes and provider/live limitations in `docs/reports/P13.md`. Follow the live Orca preamble, process coordinator follow-ups before starting new files/after tests/before completion, then send exactly one truthful worker completion and idle.
```

## 2026-11-02 · P13 retry fencing

Coordinator → worker · Orca task spec · prompt · Evidence — commit `9bc9ecd`

```text
Target: P13 channel module, worker, tests and SQL proposal in the existing [private branch] worktree. Change: fix the review findings before canonical integration: recovered outbound effects may repeat only if the currently resolved adapter also declares idempotent delivery; when a prior dispatch outcome is unknown, an unavailable or non-idempotent current adapter must leave the job in needs_reconciliation, not park or resend. Clear or correctly scope stale dispatch_started_at when jobs leave a lease and are retried/resumed, and update the SQL proposal for every transition to pending so a crash before the next startDispatch is not misclassified as a prior external effect. Document that inbound handlers must use ctx.idempotencyKey with an idempotent domain operation, and add focused unit evidence for safe/unsafe recovery and stable inbound idempotency identity. Constraints: stay on this existing P13 branch/worktree, no canonical migration or generated types, no database start/reset/apply, no provider access, no changes to shared contracts/platform or package manifests. Acceptance: focused tests cover a recovered outbound job with current idempotent adapter (same key retry), a current non-idempotent or unavailable adapter (needs_reconciliation, no call), stable inbound key across retry; SQL proposal clears the stale marker on retry/resume and documents the remaining DB test; run pnpm check and pnpm build, report exact results and commit. Commit and update docs/reports/P13.md, then send one truthful completion for this new Task.
```

## 2026-11-02 · P13 lock ordering

Coordinator → worker · Orca task spec · prompt · Evidence — commit `0a17b7e`

```text
Target: SQL proposal and contract/report documentation in existing branch [private branch]. Change: remove the lock-order inversion between per-scope advisory locks and channel_jobs row locks. Enqueue currently takes scope advisory lock before row updates; ensure every other path needing both takes the scope lock before FOR UPDATE/update of job rows. Review channel_claim, channel_start_dispatch, channel_finish, channel_mark_succeeded, channel_reconcile, channel_operator_retry, and any helper they call. For claim, preserve SKIP LOCKED and revalidate candidate readiness/token after taking scope lock before locking the row; for start/finish/reconcile, read immutable scope key without row lock, take scope lock, then lock/revalidate row. Avoid scope-lock→row-lock cycles in nested helper calls and document the one global order in proposal/contracts. Add a precise two-session deadlock regression plan to docs/reports/P13.md, including enqueue versus claim and enqueue versus startDispatch; actual Postgres test remains coordinator-gated. Constraints: existing P13 worktree/branch only; no canonical migration/types/contracts in src/contracts, no DB start/reset/apply, no DB slot, no provider/live access, no manifest/dependency changes. Acceptance: proposal routines use one consistent lock order, lock/token/state checks still cover concurrency and revision supersession, report names changed routines and exact unresolved DB evidence; run pnpm check and formatting/diff checks, commit and send truthful completion for this new Task.
```

## 2026-11-02 · P05

Coordinator → worker · Git dispatch brief · prompt · Evidence — commit `79b283d`

```text
# P05 — Dated pricing, quotes and restrictions

**Ready baseline:** `ff98b5e` verified reservation/inventory implementation; current `main` also contains coordinator docs/contracts. P02 is integrated. P05 is independent of the unfinished P04/P07 feature code and must not touch their worktrees.

## Start and inspect

Read `AGENTS.md`, PLAN §§1–3, `docs/STATUS.md`, TASKS P05, ARCHITECTURE §§3–6, ACCEPTANCE A02/A06/A17, and `docs/INTEGRATIONS.md` for current source-data gaps. Inspect existing scripts, reservation public interface, room-type occupancy and inventory search. Use the configured model defaults; no override.

## Target and ownership

Implement a Spanish desktop owner rate-management and stay-quote slice for dated rates and supported restrictions.

- Owned: `src/modules/rates/**`, `src/app/(staff)/tarifas/**`, rate-specific tests, `docs/proposals/P05-rates.sql`, and `docs/reports/P05.md`.
- Shared contracts, actual migrations/generated types, `src/modules/reservations/**`, existing reservation routes/forms, common layout, permissions, package manifests and `docs/STATUS.md` remain coordinator-owned. Ask with exact caller impact and proposed signatures/migration before depending on a shared change. Continue independent rate-module work while waiting.
- Do not write reservations, stay items, inventory counters or folios directly. Quotes are suggestions and do not reserve inventory. Booking submission must use the reservation interface and revalidate dates, availability, rates, restrictions and revision in its transaction.

## Domain requirements

- Rates are property/room-type scoped and apply to local hotel nights using `[arrival, departure)` dates. Preserve rate/rule revision and an exact nightly breakdown in each quote.
- Use integer minor units and explicit currency throughout; serialize as decimal strings and use `bigint` for arithmetic. Never sum different currencies or infer the pilot hotel's real rates, tax, fees, currency or policies.
- Make inclusion/tax/fee behavior explicit and configurable. Use deterministic documented rounding. Do not invent legal tax rules. Unknown or missing configuration returns a clear pending/validation outcome, not a successful zero-price quote.
- Implement and validate supported date restrictions: min/max stay, stop-sell, closed to arrival and closed to departure. Validate occupancy against the existing room-type capacity and any configured rule. Explain which nightly rule prevents the stay.
- Owner rate changes require `rates.manage`, a reason, revision/idempotency or equivalent stale-write protection, and audit history. The permission already exists; do not invent/regrant it.
- Editing future rates must not rewrite accepted reservation price evidence. Identify a small atomic price-snapshot seam for reservation create/change and ask the coordinator; do not implement it by writing P02-owned reservation tables. Treat its absence as an explicit integration blocker until the coordinator publishes the interface/migration.
- No provider/channel rate publication is part of this task. P13–P15 adapters must later report supported versus unsupported restriction capabilities; nothing here may claim an OTA update.

## Environment and checks

Use the fresh isolated worktree's slot 4: `pnpm install --frozen-lockfile`, then `pnpm setup:local --slot 4`. Only fictional local data. The local machine currently has three minimal Supabase slots running; do not start a fourth stack unless the coordinator explicitly assigns slot 4 after checking resources. Until then, run unit checks and use clearly labeled UI fixtures; do not present them as database or A06 acceptance. Do not reset or migrate slots 0, 2 or 3.

Add meaningful tests for date boundaries, missing-rate gaps, min/max stay, stop-sell, closed-to-arrival/departure, occupancy, currency separation, exact nightly math/rounding, stale rate edits, and unchanged accepted price snapshots when the atomic reservation seam is available. Run the checks allowed by the available environment and report actual results, including any blocked A06 cases.

Commit the task branch and report `docs/reports/P05.md` with Task/Dispatch/commit, changed files, acceptance IDs, exact commands/results, fixture/database/provider mode, schema/interface proposals, and remaining gaps. Follow the live Orca check/reply/worker_done requirements. Do not self-merge.
```

## 2026-11-02 · P06

Coordinator → worker · Git dispatch brief · prompt · Evidence — commit `6f6e14f`

```text
# P06 — Housekeeping and maintenance

**Baseline:** integrated main commit `2129d99` (P04 guest/stay workflows and canonical P04/P07 schemas). P02 reservation/inventory and P04 dependencies are integrated and verified locally.

## Read and confirm

Read `AGENTS.md`, PLAN sections 1–3, `docs/STATUS.md`, TASKS P06, ARCHITECTURE sections 3–6, and ACCEPTANCE A07. Confirm your new isolated worktree and slot 5 before editing. Inspect current reservation and stay public interfaces; do not recreate their behavior.

## Result

Implement a Spanish desktop operations workspace where reception can create, assign and complete cleaning or maintenance tasks and see status/timestamp history. Support dated room out-of-service periods with conflicts surfaced to staff. Keep the distinction between completing a cleaning task and making a room sellable; don't invent the pilot hotel's real policy. Use fictional fixtures only.

## Owned files

- `src/modules/operations/**`
- `src/app/(staff)/operaciones/**`
- P06-specific tests
- `docs/proposals/P06-operations.sql`
- `docs/reports/P06.md`

Do not edit shared layout/navigation, `src/contracts/**`, generated types, migrations, reservation/guest/stay modules, package manifests or `docs/STATUS.md`. The coordinator owns those shared changes and will integrate the operations link after review.

## Frozen interfaces and ownership boundaries

- Use the existing property-scoped `Actor` and `operations.manage` permission. Enforce authorization in the database mutation interface as well as the UI.
- For dated out-of-service blocks, use the public `createReservationService(...).setInventoryBlock(...)` interface. It owns inventory locks, conflict detection, reason and idempotency. Do not write `inventory_blocks` or inventory-night rows directly.
- Use P04's public stay service for current room-readiness/turnover reads. `room_turnover_needs` and `private.room_readiness` belong to the P04/coordinator schema. Do not write P04 tables or import reservation-module internals. If task completion needs to resolve a turnover or change readiness, ask the coordinator for a narrow public mutation seam with the affected caller and a proposed migration; continue independent work while waiting.
- P06 may propose its own task/event schema and SQL interface in the named proposal. The coordinator alone authors canonical migrations and generated types. Keep proposal testing isolated to slot 5 after the interface is agreed; never reset or migrate slots 0, 2, 3 or 4.

## Domain and safety

- All records are property-scoped; preserve actor, reason, idempotency and UTC event instants. Hotel dates are local dates and use `[arrival, departure)` semantics.
- A maintenance task is not itself an out-of-service block. Creating/removing the dated block uses the reservation public interface and makes conflicts visible; no room or reservation is silently deactivated.
- Until an approved readiness-write seam exists, report cleanliness/readiness as unknown rather than clean. A fixture-only task result is not A07 database acceptance.
- No real guest data, owner policy assumptions, provider behavior, paid service, or live operation. User-facing copy and errors are Spanish. No AI business writes.

## Observable checks

Target A07 with the public module interface and synthetic local database: create, assign and complete cleaning/maintenance tasks; verify actor/time/status history and denied access; create and release an out-of-service date range; show a conflicting stay without deleting or rewriting it; distinguish cleaning completion from sellable availability; prove idempotency and property isolation. Add focused unit tests for input/range/error mapping. Keep local proposal, canonical integration, provider and live evidence clearly separate.

Use only slot 5 (app 3105, Supabase API 55101, DB 55102); run `pnpm setup:local --slot 5` in this worktree before any local DB start. Four minimal stacks are currently active; the coordinator explicitly approved this fifth isolated slot after checking container memory and disk. Report exact commands/results and any unavailable shared seam honestly.

Commit the feature branch and `docs/reports/P06.md`; include Task/Dispatch, changed files, acceptance IDs, checks/results, local fixture/database mode, proposed/shared changes and remaining gaps. Do not merge. Follow the live Orca preamble for messages, completion, idle and reuse. Do not settle A07 as complete while a required shared seam is unavailable.
```

## 2026-11-02 · P07-resume

Coordinator → worker · Git dispatch brief · prompt

```text
# P07 checkpoint / continuation message

Sent to the active P07 Dispatch `[runtime ID]` after a read-only terminal read showed the configured Codex usage-limit notice. Message receipt: `[runtime ID]`.

> The read-only terminal screen still shows the configured Codex usage-limit notice and ends at the interactive prompt; the worker is not marked complete. Continue this same P07 Task in your exact worktree if usage is available: first check and process all coordinator mail, then finish the assigned ledger scope, commit it, and update the worker report with exact evidence. Do not touch shared canonical migrations/types or another task’s files. If the usage limit still blocks continuation, preserve all work and send a concise checkpoint with the current commit, changed files, checks already run, the exact blocker and the next safe action; do not claim success or start a duplicate worker.
```

## 2026-11-02 · P13-followup

Coordinator → worker · Git dispatch brief · prompt · Evidence — commit `9bc9ecd`

```text
# P13 follow-up — fence recovered retries

Target: P13 channel module, worker, tests and SQL proposal in the existing `[private branch]` worktree.

Change: fix the review findings before canonical integration: recovered outbound effects may repeat only if the currently resolved adapter also declares idempotent delivery; when a prior dispatch outcome is unknown, an unavailable or non-idempotent current adapter must leave the job in `needs_reconciliation`, not park or resend. Clear or correctly scope stale `dispatch_started_at` when jobs leave a lease and are retried/resumed, and update the SQL proposal for every transition to pending so a crash before the next `startDispatch` is not misclassified as a prior external effect. Document that inbound handlers must use `ctx.idempotencyKey` with an idempotent domain operation, and add focused unit evidence for safe/unsafe recovery and stable inbound idempotency identity.

Constraints: stay on this existing P13 branch/worktree, no canonical migration or generated types, no database start/reset/apply, no provider access, no changes to shared contracts/platform or package manifests.

Acceptance: focused tests cover a recovered outbound job with current idempotent adapter (same key retry), a current non-idempotent or unavailable adapter (`needs_reconciliation`, no call), stable inbound key across retry; SQL proposal clears the stale marker on retry/resume and documents the remaining DB test; run `pnpm check` and `pnpm build`, report exact results and commit. Commit and update `docs/reports/P13.md`, then send one truthful completion for this new Task.
```

## 2026-11-02 · P13 independent lock-order review

Coordinator → worker · Git dispatch brief · prompt

```text
# P13 lock-order review steering

Sent to active P13 lock-order Dispatch `[runtime ID]` after the independent read-only SQL concurrency review. Archive the exact body after sending.

> Independent review confirms two concrete deadlock cycles: (1) `channel_start_dispatch` locks the job row then waits for the scope advisory lock while a newer `channel_enqueue` holds that scope lock and waits to supersede the older leased, not-yet-started row; (2) successful `channel_finish` / confirmed-delivered `channel_reconcile` lock the job then wait for the scope lock while a same-dedupe-key enqueue holds the scope lock and waits on the unique conflict. `channel_claim` currently uses `pg_try_advisory_xact_lock`, so its row→try-lock path is nonblocking and does not by itself form a deadlock; do not change it to a blocking wait. Please fix the confirmed blocking cycles, preserve `SKIP LOCKED`, token/state revalidation and revision ordering, and include the two exact interleavings in the DB test plan. Keep DB access pending coordinator approval.
```

## 2026-11-02 · P13-lock-order

Coordinator → worker · Git dispatch brief · prompt · Evidence — commit `0a17b7e`

```text
# P13 follow-up — consistent scope lock order

Target: SQL proposal and contract/report documentation in the existing branch `[private branch]`.

Change: remove the lock-order inversion between per-scope advisory locks and `channel_jobs` row locks. Enqueue currently takes the scope advisory lock before row updates; ensure every other path needing both takes the scope lock before `FOR UPDATE`/update of job rows. Review `channel_claim`, `channel_start_dispatch`, `channel_finish`, `channel_mark_succeeded`, `channel_reconcile`, `channel_operator_retry`, and any helper they call. For claim, preserve `SKIP LOCKED` and revalidate candidate readiness/token after taking scope lock before locking the row; for start/finish/reconcile, read immutable scope key without row lock, take scope lock, then lock/revalidate row. Avoid scope-lock→row-lock cycles in nested helper calls and document the one global order in proposal/contracts. Add a precise two-session deadlock regression plan to `docs/reports/P13.md`, including enqueue versus claim and enqueue versus `startDispatch`; actual Postgres test remains coordinator-gated.

Constraints: existing P13 worktree/branch only; no canonical migration/types/contracts in `src/contracts`, no DB start/reset/apply, no DB slot, no provider/live access, no manifest/dependency changes.

Acceptance: proposal routines use one consistent lock order, lock/token/state checks still cover concurrency and revision supersession, report names changed routines and exact unresolved DB evidence; run `pnpm check` and formatting/diff checks, commit and send truthful completion for this new Task.

## Coordinator review clarification

The independent review confirms deadlock cycles for `channel_start_dispatch` versus a newer `channel_enqueue`, and successful `channel_finish` / confirmed-delivered `channel_reconcile` versus a same-dedupe-key enqueue. `channel_claim` currently uses `pg_try_advisory_xact_lock`, which is nonblocking; that row→try-lock path alone does not form a deadlock. Preserve this nonblocking behavior or use the global lock order without introducing a blocking cycle. The exact steering message is archived at [P13 lock-order review note]([identifier or secret].md).
```

## Worker reports and verification

- 2026-10-30 · Worker → coordinator · **P01 — Bootstrap.** Delivered an installable baseline with fixture login and a tracer booking. The checked-in report records the direct handoff’s outcome. Commit `acf9b15`.

- 2026-10-30 · Worker → coordinator · **P02 — Inventory.** Implemented transactional reservation and conflict checks. The coordinator subsequently verified the combined inventory and calendar work. Commit `901d17b`.

- 2026-10-30 · Worker → coordinator · **P03 — Reservation workspace.** Built the Spanish calendar, list, and reservation forms against the agreed interface. The combined check used the real local module. Commit `679169a`.

- 2026-11-02 · Worker → coordinator · **P04–P06 — Guests, rates, operations.** Recorded stay-lifecycle and reception checks, dated pricing acceptance, and housekeeping/maintenance evidence. Shared migrations received separate review. Commit `6f6e14f`.

- 2026-11-02 · Worker → coordinator · **P10/P13 — Inbox and durable channels.** Delivered conversation and outbox behavior with fictional providers. Follow-ups fixed retry fencing and lock order. Commit `0a17b7e`.

- 2026-11-03 · Worker → coordinator · **P07 — Finance.** Delivered the folio service, a Spanish folio workspace, and a checkout balance reader. Commit `c425dbf`.

- 2026-11-03 · Worker → coordinator · **P09/P11/P16/P18 — Integrated modules.** Integrated tours, provider-neutral email, file import, and read-only AI. Provider and operational verification remained separate. Commit `6d01901`.

- 2026-11-04 · Worker → coordinator · **P08/P12 — Payments and WhatsApp.** Verified simulated payment, refund, and callback flows and the WhatsApp adapter against test infrastructure. Real provider access remained separate. Commit `dd847f8`.

- 2026-11-04 · Worker → coordinator · **P14/P15 — OTA adapters.** Verified channel journeys with fake servers. Official certification and live delivery remained outstanding. Commit `12827de`.

- 2026-11-05 · Worker → coordinator · **P19 — Installation.** Checked a second-property setup journey and reviewed dependencies for the MIT distribution. Commit `afb8d8a`.

- 2026-11-05 · Worker → coordinator · **P20 — Operation and recovery.** Recorded local backup and restore, demo safeguards, and deployment documentation. Commit `e342aaf`.
