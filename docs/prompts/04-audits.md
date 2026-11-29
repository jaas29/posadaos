# Audits

[Prompt archive](../PROMPTS.md)

Five repair briefs and the reports on imports, AI, inbox accuracy, hosted runtime, and integrated operation.

## 2026-11-07 · Audit repair A — Cloudbeds consistency and reception correctness

Coordinator → worker · Dispatch preserved in transcript · prompt · Evidence — commit `3414bf4`

```text
# Audit repair A — Cloudbeds consistency and reception correctness

User explicitly requested several Codex agents in isolated worktrees to fix all issues in the PosadaOS audit. You own this implementation task, not a review-only deliverable. Work from the existing application at base c2fb16e ([private branch]), in your returned Orca worktree only. Read AGENTS.md, PLAN sections 1–3, docs/STATUS.md, docs/ARCHITECTURE.md, relevant docs/TASKS.md and A01–A03/A13/A17–A18, plus the audit at [local path] - Projects/PosadaOS/Technical Audit - 2026-11-07.md. Follow the live Dispatch messaging protocol.

Own findings 1, 2, 3, 7, 8 and Cloudbeds sync robustness. Authorized files: src/modules/cloudbeds/**, src/app/(staff)/hoy/**, src/app/(staff)/cloudbeds/**, src/app/(staff)/calendario/**; necessary narrow reservation/rates public-domain enforcement and their tests; your new SQL migration supabase/migrations/20261107110000_audit_cloudbeds.sql; Cloudbeds/Hoy tests and fixtures; docs/reports/AUDIT-A.md. Shared schema changes are explicitly delegated within that named migration. You may regenerate database.types.ts in your worktree for checks; identify it for final regeneration by integration. Do not edit assistant/**, messaging/**, package manifests/lockfile, shared app layout, README, docs/STATUS.md or docs/DEPLOY.md. Coordinate public-interface changes through your Dispatch; integration will adapt assistant composition after merging.

Required outcomes:
1. Stop Cloudbeds visual occupancy from coexisting with unsafe local selling/AI promises. Prefer a small, explicit per-property companion/source-of-truth mode: when Cloudbeds is authoritative, enforce server/database boundaries on local inventory-changing writes and return an explicit unavailable/companion outcome for availability/quotes, with Spanish UI explanations. Preserve functioning independent PosadaOS mode. A display-only free-count patch is insufficient. If you implement a sound authoritative mirror inventory projection instead, it must be mapped, deduplicated, transactional and concurrency tested; do not create a second reservation application. Do not disable normal operation globally just because one property has a key or mirror history. Bind configured live Cloudbeds access to its intended property and forbid another property's owner from syncing the same credentials into a different tenant. Record/authorize explicit mode changes safely and expose necessary public read interface for integration.
2. Preserve unknown balance and explicit verified source currency; no default-currency guessing, absent balance -> zero, binary-float money conversion, or unsafe bigint number serialization. Display missing/unverified money as unknown; exclude it from collection totals and mark totals incomplete as needed. Correct multi-room balance association and currency-specific scale. Never post a charge from mirrored history.
3. Refuse live provider fetch in public demo mode and invalid environments, regardless of credentials. Test that refusal executes no network call.
4. Correct room moves in buildDay: current-room selection uses half-open local nights and is independent of input order; departures use the relevant prior-night room. No falsified readiness/occupancy.
5. Explicit OperationResult-style read failures and partial/stale states for mirror reads, Hoy messages, readiness and finance; never show all messages answered on a failed inbox read or a complete collection total after missing finance. Coordinate messaging API via public interface; you do not own messaging internals.
6. Serialize concurrent sync fetches using a per-property/account durable lease or equivalent safe guard before network I/O, not only when saving. Validate cursor/timezone assumptions, stale data warnings, unmapped rooms and room removals using fake responses; no real Cloudbeds calls.

Tests must reproduce original failures and prove new boundaries through public interfaces, including mirror-only occupancy then manual/AI calendar availability policy, currency mismatch/missing balance, demo no-network, cross-property binding, opposite-order room moves, failed reads and concurrent sync. Use fictional data only. Own disposable DB slot 12/app3112; you alone are authorized to start slot12 now. Do not touch other slots, copied .env/live keys or running original checkout. Install frozen dependencies normally; do not share/copy node_modules or keep dependency backups under source (the audit hit builder path/discovery issues doing that). Stop your own stack after database checks so other workers can test. If resources fail twice, ask once with a diagnosis.

Implement, test, commit without AI attribution, and report commit(s), owned files, commands/results, source modes, public contracts for assistant/integration, and any precise remaining external blocker in docs/reports/AUDIT-A.md and worker_done. Nonzero required checks mean incomplete/failed work until corrected or explicitly blocked, not success. Do not merge into the original branch; final integration is a separate task. No paid calls, deployments, real imports, sends, charges or provider/account changes.
```

## 2026-11-07 · Audit repair B — AI money, atomic quota and requested read-only workflows

Coordinator → worker · Dispatch preserved in transcript · prompt · Evidence — commit `943afbd`

```text
# Audit repair B — AI money, atomic quota and requested read-only workflows

User requested Codex workers to fix the audit in separate worktrees. Implement in your own Orca worktree based on c2fb16e/[private branch]; preserve original checkout. Read AGENTS.md, PLAN1–3, ARCHITECTURE, STATUS, relevant TASKS/ACCEPTANCE (especially A16/A17) and [local path] - Projects/PosadaOS/Technical Audit - 2026-11-07.md. Follow your live Dispatch.

Own findings 5 and 6 plus the assistant scope gaps: src/modules/assistant/**, src/app/(staff)/asistente/**, evals/assistant/**, assistant tests and narrow existing assistant panels; new SQL migration 20261107111000_assistant_quota.sql; docs/reports/AUDIT-B.md. Schema/contracts within assistant are expressly delegated. You may generate database.types.ts in your checkout for verification; integration will regenerate the combined version. Do not edit Cloudbeds, Hoy, calendar, messaging internals, platform connection/storage, manifests/lockfile, README/STATUS/DEPLOY or unrelated UI.

Required outcomes:
1. Currency-aware exact money grounding: USD50 cannot support CRC50; compare normalized currency and minor-unit string, relevant cited facts, and distinguish ambiguous '$' safely. Test cross-reservation/irrelevant amount contamination, decimal conventions, negatives and currency scales. Do not claim regex checks guarantee factual correctness. Keep human save/send boundary.
2. Atomic per-property quota reservation BEFORE model invocation; transaction/database check prevents concurrent final-slot claims. Define time-window semantics and failure/retry accounting. Audit/usage failures must not silently lose charged calls or allow unlimited usage. Check revocation/property permissions at database boundary, no business mutations. Test many concurrent requests under a limit of one and failed provider/audit paths. No actual paid inference in tests.
3. Complete the requested suggestion-only use cases using public read services: report explanation/daily summary and operational-task reads; grounded booking and task proposals that may prefill ordinary forms but never execute write/send/charge/refund tools. Integrate with existing UI/forms and APIs rather than designing a parallel system. Deterministic application calculations supply numbers. If supporting a proposed form requires another worker's owned file, send the proposed contract to coordinator and complete all independent module/UI work; final integration owns the cross-module form adaptation.
4. Role/property read boundaries, missing data, stale availability and provider failures remain Spanish, explicit and testable. Cloudbeds worker will provide companion availability semantics at the reservation public interface; your tools must propagate non-ok outcomes and not invent alternatives. Do not directly depend on Cloudbeds internals. Report any final composition adjustment needed.

Baseline probes in [local path] reproduced currency substitution and two simultaneous successes at limit1; treat as examples and write permanent tests with correct expected behavior. Fixtures/model fakes only; no ANTHROPIC key copied or paid eval.

Own disposable slot13/app3113, but DO NOT START a Supabase stack until coordinator approves (many old stacks already run). Begin implementation/unit checks; ask through Dispatch when DB verification is ready, continue independent work then end the turn per protocol. Never use another slot. Frozen install; no node_modules copying/backups under source. Once approved, migrate/reset only your slot and stop it when done. You may use your named migration and generated types in your isolated checkout.

Commit finished fixes without AI attribution; docs/reports/AUDIT-B.md and worker_done must include commits, files, regressions/check results, new public interfaces, budget accounting and remaining limitations. A nonzero required check means not verified until fixed. Do not merge others' branches or original branch. No deployment, accounts, terms, real guest data or sends.
```

## 2026-11-07 · Audit repair C — accurate unanswered inbox at realistic volume

Coordinator → worker · Dispatch preserved in transcript · prompt · Evidence — commit `d376e82`

```text
# Audit repair C — accurate unanswered inbox at realistic volume

Implement the audit's finding9 in a separate Orca Codex worktree, based on c2fb16e/[private branch]. Read AGENTS.md, PLAN1–3, STATUS, ARCHITECTURE, TASKS and A12/A17 plus [local path] - Projects/PosadaOS/Technical Audit - 2026-11-07.md. Follow live Dispatch. This is implementation with tested commits, not another review.

Own src/modules/messaging/**, messaging inbox/list UI if needed, messaging tests/fixtures, migration supabase/migrations/20261107112000_unanswered_threads.sql and docs/reports/AUDIT-C.md. Coordinator expressly delegates that schema/public-contract slice. Generate types in your own checkout if necessary; final integration regenerates combined types. Do NOT edit Hoy, Cloudbeds, assistant, platform DB/runtime, manifests, shared layout or README/STATUS/DEPLOY. Worker A owns Hoy and will consume your stable public interface; preserve compatible [identifier or secret]() behavior or propose the exact result contract through Dispatch before changing it.

Requirements:
- Latest-message-per-thread selection is in SQL, property/permission scoped, ordered deterministically using event timestamp/recorded timestamp policy plus stable ID tie-breaker. Select/filter unanswered BEFORE limiting/pagination. Do not retrieve every message body/history to count outstanding conversations.
- Accurate outstanding count plus usable pagination/limit contract, without hiding older unanswered threads because 100 recent answered threads are selected first. Distinguish empty, denied, failure and partial states.
- Handle >100 threads and >1000 messages across threads without PostgREST max_rows truncation; busy answered threads cannot crowd out a quieter pending thread. A later staff reply removes it; a later inbound reopens it. Preserve thread guest/draft metadata and explicit send boundaries.
- Include query/permission/other-property regressions, boundary/timestamp tie tests, failed-read behavior, and a meaningful browser journey where appropriate. No provider network/guest send.

Own disposable DB slot14/app3114 but do not start it until coordinator grants DB capacity. Work on code/unit tests first; ask through Dispatch when real DB verification is ready, continue independent work and end the turn per protocol. Do not reset or migrate any other slot. Frozen dependency install, not shared/copied node_modules. Stop your slot when done.

Commit only this slice without AI attribution. Report commits, files, exact commands/results, SQL scale behavior and result API for workerA/integration in docs/reports/AUDIT-C.md and worker_done. Nonzero required checks are failures until resolved; report blockers honestly. Leave main/original redesign branch untouched and do not integrate other workers.
```

## 2026-11-07 · Audit repair D — hosted runtime, durable import staging and operational documentation

Coordinator → worker · Dispatch preserved in transcript · prompt · Evidence — commit `22654f0`

```text
# Audit repair D — hosted runtime, durable import staging and operational documentation

Implement audit finding4 and hosted import/documentation gaps in a separate Codex Orca worktree from c2fb16e/[private branch]. Read AGENTS.md, PLAN1–3, STATUS, ARCHITECTURE, INTEGRATIONS, TASKS, A13/A17–A20 and [local path] - Projects/PosadaOS/Technical Audit - 2026-11-07.md. Follow live Dispatch. No actual host/account/provider creation or deployment is authorized.

Own src/platform/local-db.ts and new trusted runtime connection module(s); src/workers/**; callback route connection wiring under src/app/api/canales/**; src/modules/migration/storage.ts and its public-service composition/tests; deployment/runtime scripts/docs. You are explicitly delegated package.json/pnpm-lock.yaml and .env.example if needed (promote existing pg dependency rather than new service). Your migrations are 20261107113000_hosted_runtime.sql and 20261107113100_import_staging.sql only; schema/least-privilege roles for these are delegated. Generated types may be regenerated locally; final integration resolves/regen combined. Own docs/DEPLOY.md and docs/reports/AUDIT-D.md; README/STATUS/RELEASE-DRAFT are reserved for integration. Do not edit assistant, Cloudbeds/Hoy, messaging internals or other workers' migrations.

Required outcomes:
1. Trusted server-only hosted DB path for durable worker and authenticated provider callbacks that currently always get null outside local mode. Explicit staging/live configuration, TLS verification, safe pool limits/termination, no secret logging or browser key, no universal staff bypass. Define least-privilege database permissions for channel intake/processing needed by existing code; separate privileged infrastructure from staff user RLS. Preserve guarded local behavior and compatibility exports used by other workers. Fail configuration explicitly in Spanish. Live fake providers remain refused; no credentials required for local tests.
2. Worker startup, graceful shutdown, bounded run/health/status diagnostics and restart/recovery behavior fit a documented deployable Node/container process. Prefer existing dependencies/infrastructure. Demo-mode outbound safeguards survive hosted config. Include secret-safe runtime validation and reproducible configuration instructions. Do not claim hosted operation was verified if only locally exercised.
[tabular data omitted]
4. Repair stale DEPLOY.md statements that P13/job tables do not exist; document actual worker, callbacks, hosted migration staging, backup/recovery, production dependency installation and remaining owner/external steps. Add diagnostics equivalent to jobs:status if useful; never mutate/retry during health reads.

Own disposable DB slot15/app3115, but do NOT start a stack until coordinator approves (many old stacks run). Implement and unit-test first; ask through Dispatch when ready for DB checks, continue independent work then end your turn. Never touch/reset existing slots. Frozen install, no copied node_modules or backups inside source. Stop your approved slot once tests finish. Local loopback tests may validate hosted-style code with explicit isolated config; never bypass a production safety condition merely to make a test pass. Explain evidence limits.

Commit tested implementation without AI attribution. docs/reports/AUDIT-D.md and worker_done include commits/files, exact permission model, env names (no secrets), tests and crash/replay evidence, deployment packaging, remaining actual-host/provider blockers. Nonzero required checks are failures until fixed. Do not merge the original branch or other workers. No cloud spend/terms, paid model calls, real guest data, sends, charges or deployment.
```

## 2026-11-07 · Audit repair E — integrate, finish cross-module workflows and verify

Coordinator → worker · Dispatch preserved in transcript · prompt · Evidence — commit `22aaba39`

```text
# Audit repair E — integrate, finish cross-module workflows and verify

This task depends on all four audit repair tasks. Start only once their work has settled successfully or explicit evidence supports a safe integration follow-up. User requested several Codex agents in isolated worktrees to fix all audit findings. Own a new integration worktree branched from c2fb16e / [private branch]; leave original checkout/branch untouched. Read AGENTS.md, PLAN1–3, ARCHITECTURE, STATUS, INTEGRATIONS, ACCEPTANCE, TASKS and [local path] - Projects/PosadaOS/Technical Audit - 2026-11-07.md. Follow your live Dispatch protocol. This is implementation, integration and verification, not just review.

Prerequisite branches/worktrees under [local path]
- audit-cloudbeds: [runtime ID], Dispatch [runtime ID]; report docs/reports/AUDIT-A.md.
- audit-assistant: [runtime ID], Dispatch [runtime ID]; report docs/reports/AUDIT-B.md.
- audit-inbox: [runtime ID], Dispatch [runtime ID]; report docs/reports/AUDIT-C.md.
- audit-runtime: [runtime ID], Dispatch [runtime ID]; report docs/reports/AUDIT-D.md.

Read actual completion reports and commits from the coordinator; do not infer success from branch existence. Integrate only their scoped tested commits, resolve conflicts carefully and regenerate combined database.types.ts. You are explicitly delegated shared contracts/schema/type integration, manifests/lockfile conflict resolution and cross-module UI composition needed to finish the audit repairs. Preserve the architecture, no parallel app/rewrite. Keep migrations append-only and uniquely ordered (A 20261107110000, B111000, C112000, D113000/113100). Read each diff instead of blindly merging. Fix combined regressions or ask the originating worker with evidence.

Required final outcomes:
1. Every audit finding 1–9 has code fixes plus regression evidence, or a precise external blocker, never a simulated completion. Confirm Cloudbeds source-of-truth mode reaches local booking/assignment/quote/assistant/calendar/report surfaces; no double counting or fictional availability. All financial values preserve currency and unknown state. Demo/privacy and property-binding boundaries hold.
2. Wire accurate outstanding inbox count/pagination into Hoy; failed reads stay explicit, never healthy empty. Correct room moves/order and incomplete totals. Match A/C final public contracts without modifying already-working business invariants.
3. Complete read-only assistant report/task/booking-proposal integrations through normal user forms. Each submission revalidates current authorization, revision, dates/inventory and prices. Product model tools must never write/send/charge/refund/create tasks. Deterministic demo and disabled-provider modes still work, without paid inference.
4. Complete reception workflow consistency where the audit identified unfinished layouts: use existing theme/primitives and implement the shared detail side panel for high-frequency calendar/reservation/message interactions where appropriate, keyboard/focus/accessibility included. Preserve ordinary full-page links and workflows. Do not add gratuitous cosmetic redesign or premium dependencies. Report honest remaining actual hotel usability sign-off.
5. Add and run one complete synthetic A18 scenario: file import -> guest/history -> room preparation -> check-in -> tour/transfer -> explicit fake/local message send -> simulated payment reconciliation -> check-out -> cleaning -> report/audit final totals. Include cancellation/refund exception and external modification path with actual IDs/assertions. Clearly local/fake, never live evidence. Preserve importer reconciliation safeguards; do not bypass domain rules to make tests pass.
6. Verify hosted-style callback -> durable job -> worker -> exactly one business effect, crash/restart/duplicate replay, and cross-instance import staging using the implemented runtime. Rehearse backup/restore into a separate disposable environment if feasible and record measured data window/time. No real hosted deployment or credentials needed; distinguish local emulation from actual hosted evidence.
7. Update README, docs/STATUS.md, docs/reports/RELEASE-DRAFT.md and your report docs/reports/AUDIT-INTEGRATION.md to the exact verified commit and actual assistant capabilities, working P13/runtime, modes and open external provider/owner inputs. Coordinate DEPLOY.md final consistency with D. Preserve every requested requirement; provider accounts/access, real hotel inventory/currency and real-data validation cannot be fabricated. Include actionable remaining owner/provider steps without sending outreach.

Own disposable integration slot16/app3116. Before starting, ensure earlier repair workers stopped their assigned stacks; ask coordinator if resource custody is unclear. Never reset original slot0 or older retained stacks. Install frozen dependencies directly, no copied/shared node_modules and no backups of dependency/build trees under source. Only fictional fixtures/no copied original .env. Run scoped regressions, then pnpm check, real DB integration, production build/browser journeys, db:lint and generated-type drift check on the integrated commit. Test permission/property isolation, concurrency, idempotency and explicit failure outcomes meaningfully. Existing obsolete unavailable-operation skip may remain with explanation. If a technical blocker repeats twice, report diagnosis/options rather than unchanged retries.

Commit all finished work without AI attribution, leave the integration branch available to user and original branch intact, stop your own DB/test servers after checks, and worker_done with exact branch/path/head, included worker commits, files, requirement/acceptance outcomes, commands/counts and honest external blockers. Nonzero required checks mean incomplete until fixed; do not claim the hotel is production-ready based on synthetic evidence. No paid services/API inference, live deployment, provider terms/accounts, real import, guest contact, charges or refunds.
```

## Worker reports and verification

- 2026-11-07 · Worker → coordinator · **Audit A — Reception and imports.** Checked reservation reconciliation and reception workflows with fictional inputs. Commit `3414bf4`.

- 2026-11-07 · Worker → coordinator · **Audit B — AI safeguards.** Verified typed money facts, atomic quota enforcement, and suggestion-only behavior. Commit `943afbd`.

- 2026-11-07 · Worker → coordinator · **Audit C — Inbox accuracy.** Exercised unanswered conversation queries with realistic synthetic volume. Commit `d376e82`.

- 2026-11-07 · Worker → coordinator · **Audit D — Hosted runtime.** Added durable import staging and constrained runtime database access. Commit `22654f0`.

- 2026-11-08 · Worker → coordinator · **Audit E — Integration.** Integrated repairs and ran the fictional hotel-day and recovery checks. External provider gates remained open. Commit `22aaba39`.
