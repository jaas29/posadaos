# Worker, email, switch-day matching, and direct booking

[Prompt archive](../PROMPTS.md)

The owner authorized four parallel implementation briefs with explicit operational limits.

## 2026-11-26 · Research options and trial email with a personal sender

Owner → coordinator · Claude Code · prompt

```text
1. Yes i will do it in a little bit.
2. So the use gmail. But i think i will put my personal emial first to undertsand how it works and for the demo maybe.
3. I want you to research more about that maybe go through reddit or social media as see if people has use it. Also give me a complete prompt to put cxodex to find another cheap option and look in social media like reddit if people has done something like this and find a cheap way of doing it.
```

## 2026-11-27 · Task W11 — Email sending from the hotel's Gmail (ready to switch on)

Coordinator → worker · Dispatch preserved in transcript · prompt · Evidence — commit `3a54496`

```text
# Task W11 — Email sending from the hotel's Gmail (ready to switch on)

Repository: PosadaOS private repo. Read AGENTS.md, docs/INTEGRATIONS.md (email), docs/DEPLOY.md, src/modules/email/* (provider-neutral SMTP, durable message.send jobs processed by the worker), src/modules/messaging, src/modules/property/config.ts (channel accounts) and src/app/(staff)/configuracion/canales. Commit on your own branch; NEVER add Co-Authored-By or any AI attribution; do not push. Never touch hosted Supabase/Netlify; never send a real email to a real person; never read private storage/. Use local Supabase slot 17 ONLY if free (else 18; check docker ps); stop it at the end. Make reasonable decisions; the owner is not available for questions.

## Goal
The owner will first test with their PERSONAL Gmail (later the hotel's Gmail) using a Google App Password (16 chars, requires 2-Step Verification). Make email sending ready so the owner only needs to: create the app password, put a few values in Netlify (secret), add the sender account in Configuración, and send a test.

## Do
1. Verify the existing SMTP adapter works with Gmail SMTP (smtp.gmail.com, port 465 implicit TLS or 587 STARTTLS — choose per Google docs, cite URL), env mode `live` rules (POSADA_EMAIL_MODE=live requires POSADA_ENV_MODE=live and TLS), From address must equal the Gmail account (or a verified alias) — enforce/validate and give a clear Spanish error. Respect Gmail sending limits (document ~500/day for consumer Gmail, cite source) and add a conservative per-property daily cap with a Spanish message when reached.
2. Owner-facing setup in Configuración → Canales (or the existing channel accounts UI): make it possible for the OWNER to add/enable the email channel account (sender address, display name) without SQL, if not already possible; secrets (app password) stay ONLY in server env (Netlify secret), never in the database or UI. Show status: "Correo: configurado / no configurado / modo local" and the last send result.
3. "Enviar correo de prueba" action (owner only): sends a short Spanish test email to an address the owner types (default: the sender itself), through the normal durable job path (so it requires the worker to run; if no worker has processed it within a few minutes, show "en cola: el procesador en segundo plano no está activo" — another worker, W10, is putting the worker online). Never auto-send to guests.
4. Inbound email (receiving guest replies) is OUT of scope; document that replies arrive in the Gmail inbox as normal.
5. Tests: unit for config validation (Gmail host/port/TLS/from mismatch/daily cap), integration with the local SMTP catcher (test email delivered once, cap enforced, non-owner denied), e2e for the settings + test-email flow.
6. Run pnpm check, pnpm test:integration (your slot), pnpm db:lint, pnpm db:types (commit if changed; SQL only in new append-only migrations dated after 20261127130000 — W10 may also add one; use 20261127150000 to avoid collision), relevant e2e; restore docs/design/** if modified.
7. Docs: docs/INTEGRATIONS.md email section "Gmail (prueba)" with exact owner steps: create app password (link [external URL]), Netlify env vars to add (names, which are secret, Functions scope), Configuración steps, how to send the test, how to switch later to the hotel Gmail; .env.example entries (no values).
Coordinate: do NOT edit src/workers/**, .github/**, netlify.toml or the worker trigger route (W10 owns those). If you need a change there, describe it in your report.
Report: commits, files, test counts, owner steps, limitations.
```

## 2026-11-27 · Task W10 — Run the background worker online, free or near-free

Coordinator → worker · Dispatch preserved in transcript · prompt · Evidence — commit `30ead47`

```text
# Task W10 — Run the background worker online, free or near-free

Repository: PosadaOS private repo (Next.js on Netlify Free + Supabase Free). Read AGENTS.md, docs/DEPLOY.md (§6 worker/runtime, §10 hosted pilot), docs/INTEGRATIONS.md, src/workers/* (main.ts, wiring.ts, status.ts), src/platform/runtime-db*.ts, supabase migrations for the runtime role (posada_runtime) and channel jobs. Commit on your own branch; NEVER add Co-Authored-By or any AI attribution; do not push. Never touch the hosted Supabase project, Netlify settings or GitHub secrets yourself — prepare everything and write exact owner steps. Never read private storage/. Use local Supabase slot 16 ONLY if free (check `docker ps` for posada-slot-16; if in use, use slot 17); stop it at the end. The owner is away from the details: make reasonable decisions and document them.

## Goal
Today the durable worker (outbox/inbox jobs: email sending, channel-manager ARI pushes and inbound reservation processing for channel manager B/channel manager A, WhatsApp, reconciliation) only runs on a developer machine. Make it run online for the hosted pilot at near-zero cost.

## Do
1. Compare options with real current limits/costs (check official pricing/docs, cite URLs + date): (a) GitHub Actions scheduled workflow running `pnpm worker:start --once` (private repo: 2,000 free minutes/month, billed per started minute, cron min 5 min — compute monthly minutes at 5/10/15/30-min cadence including existing CI usage ~15 min per push); (b) Netlify Scheduled Functions invoking one bounded worker batch inside the Next/Netlify runtime (check Netlify Free credit costs per invocation/compute and max duration); (c) Supabase pg_cron + pg_net (available on Free) calling a protected Netlify route (e.g. POST /api/worker/tick with a server secret, constant-time compare) every 1–5 minutes to run one bounded batch; (d) other free hosts (only if clearly better). Also: inbound webhooks (channel manager B/channel manager A/email/WhatsApp) already enqueue durably; consider triggering a bounded batch right after enqueue (fire-and-forget, safe) to reduce latency.
[tabular data omitted]
3. The runtime DB credential: the worker needs POSADA_RUNTIME_DB_URL for the restricted posada_runtime role (pooler username form posada_runtime.<project-ref> is accepted). Write an owner script/SQL to create/rotate the role password on the hosted project (owner runs it in the Supabase SQL editor) and exact steps to store values in Netlify (secret, Functions scope) and anywhere else needed.
4. Tests: unit/integration for the trigger auth (missing/wrong secret, replay-safe), bounded batch behavior, no overlap, and a local end-to-end: enqueue an email job (local SMTP catcher) → trigger → delivered once.
5. Run pnpm check, pnpm test:integration (on your slot), pnpm db:lint, pnpm db:types (commit if changed), relevant e2e; restore docs/design/** if modified.
6. Docs: docs/DEPLOY.md new section "Worker online" with the chosen design, cost estimate per month, owner steps (numbered, copy-paste), how to verify, how to pause; docs/PILOT.md line.
Coordinate: another worker (W11) is preparing Gmail email sending in src/modules/email and Configuración; do NOT edit src/modules/email/** or src/app/(staff)/configuracion/**; if you need changes there, describe them in your report.
Report: options table with costs and sources, chosen design and why, commits, files, test counts, exact owner steps.
```

## 2026-11-27 · Task W13 (C) — Public direct-booking page (booking engine), off by default

Coordinator → worker · Dispatch preserved in transcript · prompt · Evidence — commit `a3e3053`

```text
# Task W13 (C) — Public direct-booking page (booking engine), off by default

Repository: PosadaOS private repo. Read AGENTS.md, PLAN.md, docs/ARCHITECTURE.md, docs/INTEGRATIONS.md, src/modules/rates (quotes, accepted prices, restrictions), src/modules/reservations (normal creation path with inventory checks), src/platform/supabase/proxy-session.ts (public paths), the payments module (simulated provider; real processor pending), the Bosque UI (src/ui, docs/design/redesign-2026-11-15/DIRECTION.md). Commit on your own branch; NEVER add Co-Authored-By or AI attribution; do not push. Never read private storage/ or use real data. Use a FREE local Supabase slot among 12–15 (check `docker ps`; avoid 0, 10 and 16–18); stop it at the end. Owner unavailable: decide and document.

## Goal
Guests book directly on a public page with live availability and the hotel's real rates (from PosadaOS), no commission. It must be OFF by default per property and enabled only by the owner (Configuración), because while Cloudbeds is still the main system direct bookings made here would not reach Cloudbeds (document this prominently in the settings and docs). Later it pairs with a channel manager (channel manager B/channel manager A) so OTAs see the room as taken, and with a payment processor (ONVO/Tilopay) for deposits.

## Build
[tabular data omitted]
2. Creation goes through the NORMAL reservation path (inventory transaction, accepted price snapshot, idempotency key from the form), source "Directa (web)". Status configurable by the owner: "pendiente de confirmación por recepción" (DEFAULT) or "confirmada". New web bookings show a Hoy alert and appear in Reservas. Never trust client prices: recompute at submit and refuse stale quotes with a clear message.
3. Payments: no real processor yet — show "Pago al llegar / el hotel le contactará" by default; if the simulated payment provider is configured in local/demo mode, optionally show a deposit step clearly labeled simulated. Do not collect card data.
4. Abuse protection without paid services: per-IP and per-property rate limiting, honeypot field, minimum fill time, max nights/rooms per booking, input validation; optional Cloudflare Turnstile support behind env (off unless keys present). No secrets client-side. Public route only reads what it needs through a narrow server path (no broad anon table access; respect RLS — add SECURITY DEFINER functions scoped to enabled properties if needed).
5. Owner settings (Configuración → "Reservas directas"): enable/disable, status mode, policies text, max rooms/nights, which room types are sellable online, and a copyable link + HTML snippet for a "Reservar" button on the hotel website. Note on Google free booking links: document as future step (requires a connectivity partner feed), no implementation.
6. Confirmation email to the guest: enqueue through the existing messaging/email path ONLY if the email channel is configured; otherwise show on-screen confirmation and notify reception. (Another worker, W11, is preparing Gmail sending; do not edit src/modules/email/**; use its public interface.)
[tabular data omitted]
8. pnpm check, pnpm test:integration, pnpm db:lint, pnpm db:types (commit if changed). New SQL only in a new migration named 20261127180000_direct_booking.sql. Restore docs/design/** if e2e modifies it.
9. Docs: docs/INTEGRATIONS.md or a new docs/DIRECT-BOOKING.md (how it works, risks while Cloudbeds is primary, how to enable, website button snippet), docs/PILOT.md line.
Coordinate: do NOT edit src/workers/**, .github/**, netlify.toml, src/modules/email/**, src/modules/channels/** (other workers own them); you may add to src/app/(staff)/configuracion/ only NEW files/sections for "Reservas directas" (W11 edits the Canales settings; avoid that file). Report: commits, files, tests, decisions, owner steps.
```

## 2026-11-27 · Task W12 (B) — Switch-day matching of channel-manager reservations

Coordinator → worker · Dispatch preserved in transcript · prompt · Evidence — commit `ef0706e`

```text
# Task W12 (B) — Switch-day matching of channel-manager reservations

Repository: PosadaOS private repo. Read AGENTS.md, docs/INTEGRATIONS.md (Cloudbeds import §6, channel manager A and channel manager B sections), src/modules/migration/* (Cloudbeds import: source ids are Cloudbeds reservation numbers, NOT OTA confirmation codes; guest names, dates, room types/physical rooms, source label like "Booking.com (Hotel Collect)"/"Expedia (...)"), src/modules/channels/channel manager B/*, src/modules/channels/channel manager A/* (cutover.ts), and channel conflicts. Commit on your own branch; NEVER add Co-Authored-By or AI attribution; do not push. Never read private storage/ or use real data; fictional fixtures only. Use a FREE local Supabase slot among 12–15 (check `docker ps`; W10/W11 use 16–18; avoid 0 and 10); stop it at the end. Owner is unavailable for questions: decide and document.

## Problem
When [external URL] are switched from Cloudbeds to a channel manager (channel manager B — owner's likely choice — or channel manager A), the channel manager re-delivers ALL future OTA reservations ("pull all future reservations"). PosadaOS already holds those reservations from Cloudbeds exports, keyed by Cloudbeds numbers without OTA confirmation codes. Without matching they would be created twice (or raise false overbooking conflicts).

## Build (provider-neutral; wire into both channel manager B and channel manager A inbound paths)
1. A "switch window" mode per property+provider, explicitly started and ended by the OWNER (audited), during which inbound OTA reservations are first matched against existing future PosadaOS reservations that came from Cloudbeds imports (or local) and have no channel link yet.
[tabular data omitted]
[tabular data omitted]
4. After the window: normal processing; linked reservations then receive future modifications/cancellations from the channel correctly (idempotent by provider booking id).
5. Tests: unit for name normalization/scoring; integration (fake channel manager B/channel manager A servers) for: exact match linked once (re-delivery idempotent), two similar guests → review, no candidate → created, mismatch in room/dates → flagged, permissions, later modification/cancellation applies to the linked reservation; e2e for the review screen.
6. pnpm check, pnpm test:integration, pnpm db:lint, pnpm db:types (commit if changed). New SQL only in a new migration named 20261127170000_channel_switch_matching.sql. Restore docs/design/** if e2e modifies it.
7. Docs: docs/INTEGRATIONS.md "Día del cambio" procedure (step-by-step for the owner with channel manager B: start window → channel manager B disconnects Cloudbeds and pulls future bookings → review list → end window), docs/PILOT.md line.
Coordinate: do NOT edit src/workers/**, .github/**, netlify.toml, src/modules/email/**, src/app/(staff)/configuracion/** (other workers own them). Report: commits, files, tests, decisions, owner procedure.
```

## 2026-11-27 · Review outstanding operational work

Owner → coordinator · Claude Code · prompt

```text
SO bro what im missing now?
```

## 2026-11-27 · Authorize the first pair of tasks

Owner → coordinator · Claude Code · prompt

```text
So sent codex agents to do the option A, and D
Explain me the B and D waht does that mean
```

## 2026-11-27 · Clarify the direct-booking option

Owner → coordinator · Claude Code · prompt

```text
and c what does that one means
```

## 2026-11-27 · Authorize the other two tasks

Owner → coordinator · Claude Code · prompt

```text
Yes do that do b and c too. Sent codex agents to work pls.
From my tasks:
I will do 1,2,3 and 7 but i dont understand 7. I already checked the reception login it worked also the ai assistant in the live site, ans the emial too.
```

## 2026-11-27 · Resume coordination after an account change

Owner → coordinator · Claude Code · prompt

```text
bro i swithc my codex accoutn  in orca so now they should have like credits to work. So contniue now.
```

## 2026-11-27 · Try email with a personal account first

Owner → coordinator · Claude Code · prompt

```text
about the emal thing first i will be doing it with my personal account but once i try and everything i will piut the hotel email account is that fine?
```

## Worker reports and verification

- 2026-11-27 · Worker → coordinator · **W10 — Online worker.** Added signed scheduling, lease-aware processing, and fail-closed configuration. Hosted runtime subsequently needed the database CA fix. Commit `30ead47`.

- 2026-11-27 · Worker → coordinator · **W11 — Gmail SMTP.** Added owner-only test sending and idempotent retry handling. Automated verification exercised the signed tick rather than sending a real guest message. Commit `3a54496`.

- 2026-11-27 · Worker → coordinator · **W12 — Switch-day matching.** Delivered an owner-controlled dry run and review where external identifiers cannot confidently be paired. Commit `ef0706e`.

- 2026-11-27 · Worker → coordinator · **W13 — Direct booking.** Delivered the optional pay-on-arrival flow with server-side availability checks. It is off by default. Commit `a3e3053`.
