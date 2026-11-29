# Channel-manager research and sandboxes

[Prompt archive](../PROMPTS.md)

Public research, sandbox boundaries, and the owner’s questions about testing while the existing system remains authoritative.

The [earlier archive](earlier-archive.md) preserves the planning handoff, the first round of follow-ups, and the November 5–9 owner prompts for this period.

## 2026-11-05 · Commission channel connectivity research

Coordinator → worker · Codex · prompt

```text
Read docs/dispatch/RESEARCH-channel-connectivity.md and carry out that research brief exactly. Write only docs/discovery/codex-channel-connectivity.md.
```

## 2026-11-05 · Commission the connectivity decision brief

Coordinator → worker · Codex · prompt

```text
Read docs/dispatch/ADVICE-connectivity-plan.md and carry out that brief exactly. Write only docs/discovery/codex-recommendation.md.
```

## 2026-11-05 · ADVICE-connectivity-plan

Coordinator → worker · Git dispatch brief · prompt

```text
# Brief: personal recommendation on PosadaOS live connectivity (2026-11-05)

You are a pragmatic senior engineer and startup advisor. Read-only: read this repo; web research only if a fact is missing. Do not create accounts, contact vendors, or spend money. Modify only your output file.

## Who is asking

the owner. PosadaOS is the owner's open-source (MIT), Spanish-first hotel PMS for a small family hotel in Costa Rica (about 6–10 rooms; it uses Cloudbeds today). It is also his flagship résumé project for Summer 2027 internships, with a target of a feature-complete demo by 2026-11-20. His budget is a student's budget; the family pays for hotel software.

## Read first

- `docs/discovery/channel-connectivity-SUMMARY.md`, `claude-channel-connectivity.md` (including the a channel-management product addendum), `codex-channel-connectivity.md`
- `docs/STATUS.md` (what is built), `PLAN.md` (requirements R07, R10, R12, R13), `docs/DEPLOY.md`

## Question

"If you were in my position, what should I do?" Give:

1. **Cheapest scenario:** exact pieces, monthly cost, what works and what doesn't, risks.
2. **Best-case scenario:** same format; "best" means best for the hotel *and* the résumé, with no budget pressure.
3. **Your pick:** one plan, in order, with dates between now and the end of January 2027. Split it into (a) what the owner does himself (owner/account actions, conversations with his family), (b) what to build in code, and (c) what to skip.
4. Whether to keep Cloudbeds during the transition, and when to switch it off.
5. What to say on the résumé truthfully at each stage (demo only vs live at a real hotel).
6. The top three risks and how to reduce each.

Be direct and concrete; plain English for a CS undergraduate; short sections and tables. Mark unverified numbers as unverified.

## Output

Write to `docs/discovery/codex-recommendation.md`, then stop.
```

## 2026-11-05 · RESEARCH-channel-connectivity

Coordinator → worker · Git dispatch brief · prompt

```text
# Research brief: live provider connectivity for a small-hotel PMS (2026-11-05)

You are a senior hospitality-tech researcher. Work read-only: web research plus reading this repository. Do not create accounts, contact vendors, accept terms, sign up for trials, or spend money. Do not modify any file except your single output file.

## Context

PosadaOS is an open-source (MIT), Spanish-first PMS for one small family hotel in Costa Rica (about 6–10 rooms; it currently uses Cloudbeds). The code already has adapters for Booking.com and Expedia (ARI + reservations + messages), WhatsApp (Meta Graph API), email and payments. Today they run only against local fakes because the live connections need access we don't have. Read `docs/INTEGRATIONS.md` and `docs/discovery/*.md` first; they record what is already known. One example: Booking.com's connectivity-provider program says new provider integrations are paused and individual properties cannot connect directly, and Expedia excludes individual-property connections.

## Question

How do Cloudbeds-like PMS products get live connections to (1) Booking.com, (2) Expedia, (3) Airbnb and other OTAs, (4) WhatsApp, (5) payments (in Costa Rica), and (6) transactional email? What is the cheapest legitimate path for a single small hotel running its own open-source PMS?

## What to produce

[tabular data omitted]
[tabular data omitted]
3. **Gaps and "hidden" paths, each rated legal/ToS-safe, gray, or prohibited:**
   - iCal sync (which OTAs allow it for hotels vs. only homes/vacation rentals, and its limits)
   - OTA reservation-email parsing for inbound bookings
   - Running the existing paid PMS or channel manager as the "connector" while PosadaOS syncs through its API (for example Cloudbeds API, a channel-management product as a backend)
   - Extranet automation or scraping (flag the risk clearly)
   - Becoming a certified connectivity partner later; what it takes
   - Any regional (Costa Rica / LatAm) OTA or channel manager that is easier to access
4. **WhatsApp:** Meta Cloud API direct vs. BSPs (360dialog, Twilio, Gupshup, WATI). Current pricing model (per message or per conversation, free service window), the cheapest compliant option for about 200 conversations a month, and Costa Rica specifics.
[tabular data omitted]
6. **Email:** cheapest reliable transactional plus inbound-parsing provider (for example Resend, Postmark, Amazon SES, Mailgun).
7. **Recommendation:** the cheapest legitimate stack and the best-value stack, with estimated monthly cost for a 10-room hotel, plus one "creative" option. Explain risks plainly.

## Rules

- Cite a primary source (vendor pricing or docs page) for every price or eligibility claim, with the retrieval date. Mark anything unverified as unverified; never guess prices.
- Separate facts from inference.
- Write for a CS undergraduate: plain English, short sections, tables where useful.

## Output

Write the full report to `docs/discovery/codex-channel-connectivity.md` (Markdown). End with a "Sources" list. Then stop.
```

## 2026-11-26 · Task W8 — channel manager A: conflicts screen + switch-day mirroring (TEST MODE ONLY)

Coordinator → worker · Dispatch preserved in transcript · prompt · Evidence — commit `5b55c35`

```text
# Task W8 — channel manager A: conflicts screen + switch-day mirroring (TEST MODE ONLY)

Repository: PosadaOS private repo (Next.js + Supabase). Read AGENTS.md, docs/INTEGRATIONS.md (channel manager A section) and the connector in src/modules/channels/channel manager A/. Commit on your own branch; NEVER add Co-Authored-By or any AI attribution; do not push. Never read private storage/ or use real data; use the fictional demo properties. Never use a live channel manager A key; tests use the local fake channel manager A server (tests/integration/channel manager A-fake.ts). Use local Supabase slot 14 ONLY (pnpm setup:local --slot 14; pnpm db:start; pnpm demo:reset); pnpm db:stop at the end. The owner is away: do not ask questions; make reasonable decisions and document them.

## Context
A realistic test-mode trial showed: (1) when channel manager A delivers an OTA booking that PosadaOS cannot place (overbooking, unmapped room type, invalid data), a channel conflict is recorded, but reception only sees a count ("Conflictos abiertos 1") on the /canales channel manager A card — /canales/channel manager A says "Canal no disponible" because /canales/[proveedor] only serves the direct Booking/Expedia providers; (2) bookings imported from Cloudbeds exports are not mirrored to channel manager A, so on a future switch day channel manager A would consider those nights free and could sell them (real overbooking risk).

## Build
[tabular data omitted]
2. Hoy: if open channel conflicts exist, show a compact alert linking to the conflicts list (Spanish), consistent with existing Hoy alerts.
[tabular data omitted]
[tabular data omitted]
5. Docs: docs/INTEGRATIONS.md channel manager A section (conflicts, switch-day mirroring procedure), docs/PILOT.md later-work line.
Report: branch, commits, files, test counts, decisions you made, and anything left.
```

## 2026-11-26 · Order the switch migration after setup

Coordinator → worker · Dispatch preserved in transcript · prompt · Evidence — commit `00c91e6`

```text
Good work. One required fix before integration: supabase/migrations/20261126150000_nestiz_cutover.sql sorts BEFORE 20261127090000_first_run.sql, which is already applied on the hosted database, so a future supabase db push would reject or misorder it. Please git mv it to supabase/migrations/20261127120000_nestiz_cutover.sql (content unchanged unless it must reference first_run objects), then on slot 14: pnpm demo:reset (verify it applies after first_run), pnpm db:types (commit if changed), pnpm db:lint, pnpm check, pnpm test:integration, and the 4 targeted Playwright specs. Restore docs/design if e2e modifies it. Commit on your branch (no Co-Authored-By/AI attribution), pnpm db:stop, and report the new commit hash and counts.
```

## 2026-11-26 · Research low-cost channel connectivity

Coordinator → research agent · Codex · prompt

```text
You are a research agent working in the PosadaOS repository (read AGENTS.md first and follow it).
Do NOT change application code. Your only deliverable is one Markdown research report.

## Context
PosadaOS is our own open-source hotel management app (Next.js + Supabase), already in use as a
pilot at a 14-room family hotel in the pilot region, Costa Rica: 4 room types (Estándar, Superior,
Villa, the pilot hotel), currency CRC (also takes USD), Spanish-speaking staff. Today Cloudbeds is the
PMS/channel manager and we import its exports into PosadaOS. Goal: replace Cloudbeds' channel part
as cheaply as possible so PosadaOS can receive bookings and push availability/rates to
Booking.com and Expedia (Airbnb is a bonus).
Constraints already known:
- Booking.com is not onboarding new connectivity partners and does not accept direct connections
  from individual properties; Expedia does not accept individual-property API connections. So we
  need an intermediary (channel manager / connectivity API) that PosadaOS talks to.
- Owner budget target: about €10–20/month all-in for one property (stretch: up to ~€40).
- Current lead: a channel-management product (API V2 + webhooks, est. €20–45/month). a channel-management product is $130/month base +
  $7/hotel (too expensive for one hotel). Lodgify is vacation-rental oriented, API reportedly only
  on Enterprise.

## What to find
1. Every realistic cheap option to connect a custom PMS to Booking.com and Expedia for ONE small
   hotel. Check at least: a channel-management product, a channel-management product, NOBEDS, Smoobu, Hostaway, Hospitable, Guesty Lite,
   Lodgify, a channel-management product, a channel-management product, a channel-management product, a channel-management product, a channel-management product, Octorate, a channel-management product/Zak,
   HotelRunner, Rentals United, NextPax, myallocator, Hotelogix, Frontdesk Anywhere, any
   open-source projects (e.g. QloApps, HotelDruid, others), and iCal-only approaches.
2. For each: monthly price for 14 rooms / 4 room types / 2–3 channels (official pricing page
   first), whether a public API exists and on which plan, API capabilities (create/read bookings,
   push availability and rates per room type, cancellations), webhooks/push notifications,
   sandbox/test account, whether their terms allow a third-party/custom PMS to use the API,
   official certified Booking.com and Expedia connections (hotel, not only vacation rental),
   Costa Rica availability, CRC currency support, Spanish interface, contract length/setup fees.
3. Real user experiences: search Reddit (r/hotelmanagement, r/hospitality, r/AirBnB,
   r/airbnb_hosts, r/VacationRentals, r/smallbusiness, r/selfhosted, r/webdev, r/SaaS),
   Hacker News, Indie Hackers, Facebook hotel-owner groups, YouTube reviews, Trustpilot, Capterra,
   G2. Especially look for: people who built their own PMS/booking system and connected it to
   [external URL] cheaply, what they used, costs, problems (overbookings, sync delays,
   support), and hidden fees.
4. Any free/cheap route we may be missing (e.g., [external URL] programs for small
   properties, Google Hotel free booking links, combining a cheap channel manager only for
   Booking/Expedia while handling direct bookings in PosadaOS).

## Rules
- Do not sign up, contact vendors, accept terms, or pay anything.
- Prefer primary sources (official pricing/API docs) and record the retrieval date for every
  claim. Label each fact as official / user report / vendor marketing, with a confidence level.
- Never invent prices; if a price is not public, say so.
- No hotel guest data or private information in the report.

## Deliverable
Create docs/research/CHANNEL-MANAGER-OPTIONS.md containing:
1. Executive summary (5–10 lines) with a ranked shortlist of the top 3 options for this hotel.
2. Comparison table: option | est. monthly cost for this hotel | API (plan) | webhooks |
   Booking.com hotel | Expedia hotel | sandbox | CR/CRC/Spanish | user sentiment | risks.
3. User-experience section with quotes/summaries and links (Reddit etc.), dated.
4. "Build-your-own-PMS" stories: what others did and what it cost.
5. Recommended next steps for the owner (what to ask each vendor) and what PosadaOS would need
   to build for the top option.
6. Full source list with URLs and retrieval dates.
Commit only that file on a new branch named research/channel-managers with a clear commit message
(no AI attribution lines), and report the branch and commit.
```

## 2026-11-26 · Evaluate another candidate

Owner → coordinator · Codex · prompt

```text
bro what about channel manager A?
```

## 2026-11-26 · Ask where to request a quote

Owner → coordinator · Claude Code · prompt

```text
where do i sent that quote?
```

## 2026-11-26 · Check customer experiences

Owner → coordinator · Claude Code · prompt

```text
bro can you check if they work like what people say of thos eto see they worl
```

## 2026-11-26 · Review the vendor questionnaire

Owner → coordinator · Claude Code · prompt

```text
is every question makes sense? look through their page first
```

## 2026-11-26 · Explain the PMS question

Owner → coordinator · Claude Code · prompt

```text
Can our PMS what doe sthis means?
```

## 2026-11-26 · Compare candidate reviews and self-build

Owner → coordinator · Claude Code · prompt

```text
look another one we could send a message i did not like that miuhc a channel-management product because of feedback or a channel-management product. Bro cant we do our own canal manager how doe sthat work i see there are tons of places that do it what stop us to?
```

## 2026-11-26 · Follow up on the parallel research

Owner → coordinator · Claude Code · prompt

```text
look more of the codex research that looks interesitng
```

## 2026-11-26 · Explore payment collection

Owner → coordinator · Claude Code · prompt

```text
Online payments: the processor is unknown (Cloudbeds handles it today). how could i do this?
```

## 2026-11-26 · Review a vendor response on sandbox access

Owner → coordinator · Claude Code · editorial redaction

```text
[vendor reply summarized: the provider described a simulated test mode and supplied public documentation.]
```

## 2026-11-26 · Review a vendor onboarding response

Owner → coordinator · Claude Code · editorial redaction

```text
[vendor reply summarized: the provider sent product and onboarding information.]
```

## 2026-11-26 · Check isolation from the current PMS

Owner → coordinator · Claude Code · prompt

```text
my question is would that affect anything from cloudbeds or not? Like that is what i dont want. Because this is just testing
```

## 2026-11-26 · Check sandbox terms

Owner → coordinator · Claude Code · prompt

```text
lets set up channel manager A I want to make sure the API terms look good
[external URL]
```

## 2026-11-26 · Confirm test-only operation

Owner → coordinator · Claude Code · prompt

```text
mnot going live would be trying the test version right
```

## 2026-11-26 · Refine the vendor email

Owner → coordinator · Claude Code · prompt

```text
make the email good pls i dont want confusion form him
```

## 2026-11-26 · Ask about vendor AI terms

Owner → coordinator · Claude Code · prompt

```text
why we care of the AI
```

## 2026-11-26 · Proceed with free testing

Owner → coordinator · Claude Code · prompt

```text
okay i sent it. lets fdo the free testing
```

## 2026-11-26 · Review a vendor response on terms and data handling

Owner → coordinator · Claude Code · editorial redaction

```text
[vendor reply summarized: the provider clarified which terms apply and how integration data is handled.]
```

## 2026-11-26 · Draft a vendor acknowledgement

Owner → coordinator · Claude Code · prompt

```text
[screenshot]
[screenshot]  we never responded to this email lets say thanks and ehatever else. Also i will be leaving my compter without checking it because im going to celeberate thanksgiving now. So if there are agents working its dfine while they dont ask for my input
```

## 2026-11-26 · Avoid implying a purchase commitment

Owner → coordinator · Claude Code · prompt

```text
you ar ebasically telling [third party] that wr are going to use his service let do not tewll him yes now, lets just say we are keeping testing and evertyhitng
```

## 2026-11-26 · Review a vendor response on shared sandbox access

Owner → coordinator · Claude Code · editorial redaction

```text
[vendor reply summarized: the provider offered a shared sandbox and described the supported test flows.]
```

## 2026-11-27 · Task W9 — channel manager B channel-manager connector, SANDBOX ONLY

Coordinator → worker · Dispatch preserved in transcript · prompt · Evidence — commit `c67ea46`

```text
# Task W9 — channel manager B channel-manager connector, SANDBOX ONLY

Repository: PosadaOS private repo (Next.js + Supabase). Read AGENTS.md, docs/INTEGRATIONS.md (channel manager A section is the model to follow), docs/research/CHANNEL-MANAGER-OPTIONS.md (channel manager B sections), and the existing channel manager A connector in src/modules/channels/channel manager A/ (reuse its structure, safety guards, mapping, inbox/outbox, conflicts page patterns and tests). Commit on your own branch; NEVER add Co-Authored-By or any AI attribution; do not push. Never read private storage/ or use real hotel data. Use local Supabase slot 15 ONLY (pnpm setup:local --slot 15; pnpm db:start; pnpm demo:reset); pnpm db:stop at the end. The owner is away and wants this done without questions: make reasonable decisions and document them.

## Vendor facts (from channel manager B, 2026-11-27)
- Model: the PMS pushes INVENTORY (available count per room type per date), RATES (per rate plan/occupancy) and RESTRICTIONS to channel manager B; channel manager B delivers RESERVATIONS (new/modify/cancel) to the PMS by WEBHOOK POST to an endpoint the PMS provides, and re-sends if the PMS is down. The PMS cannot push bookings. CRC supported. Price US$20/month (irrelevant to code).
- Docs: [external URL] and [external URL] and the reservation callback article [external URL] ; there may also be a reservation fetch/backfill article (support.channel manager B.com ... fetch-reservations-from-channel manager B). Read them fully (curl/WebFetch) and implement exactly what they document; do not invent endpoints.
- Sandbox: use credentials supplied through the authorized local configuration. [Local retrieval details omitted.]
- channel manager B's acceptance test: rate, inventory and restriction push reflected in the sandbox UI; reservation POST via webhook. Production endpoints change at onboarding (same payloads) — implement base URL as configuration with a hard allowlist of the sandbox host(s) only.

## Build
[tabular data omitted]
2. Outbound: compute availability per room type per night from PosadaOS inventory (capacity − committed − blocked, including Cloudbeds-imported reservations — this is the key advantage: no cutover mirroring needed), rates from PosadaOS rates, restrictions; coalesce, push in documented batches, record accept/reject, retries with backoff; full resend at most daily.
3. Inbound: webhook route that verifies auth, stores into the durable inbox and returns the response channel manager B expects (per docs) quickly; worker applies new/modify/cancel through normal reservation operations with inventory checks; overbooking/unmapped → open channel conflict shown on the conflicts page (generalize the channel manager A conflicts page/Hoy alert to cover any channel provider if simple, or add an channel manager B equivalent). Idempotent by channel manager B booking id + modification/revision; out-of-order safe; cancellation never refunds. If a reservation fetch API exists, add a periodic backfill/reconciliation pull.
4. UI: /canales card "channel manager B · modo prueba (sandbox compartido)" with last push/receive, errors, mappings; mapping of room types/rate plans (ota_mapping_set style).
[tabular data omitted]
6. Run pnpm check, pnpm test:integration, pnpm db:lint, pnpm db:types (commit types if changed; new SQL only via new append-only migrations dated after 20261127120000), relevant e2e; restore docs/design/** if e2e modifies them.
7. Docs: docs/INTEGRATIONS.md channel manager B section (sandbox test procedure incl. "verify in sandbox UI at live.channel manager B.com with the shared sandbox login the owner has" — do not write the login), .env.example entries (no values), docs/research/CHANNEL-MANAGER-OPTIONS.md short "Sandbox result" note, docs/PILOT.md line.
Report: branch, commits, files, test counts, sandbox smoke output (non-sensitive), what the owner should check in the sandbox UI (which dates/rooms/rates), webhook auth decision, limitations found in channel manager B's API compared with channel manager A.
```

## 2026-11-27 · Try the second channel-manager sandbox

Owner → coordinator · Claude Code · prompt

```text
bro still try the sandboc testing as you did with channel manager A pls use the codex agents to do it as i have more credits there.
```

## 2026-11-27 · Draft a follow-up to the vendor

Owner → coordinator · Claude Code · prompt

```text
i forgot to repdind channel manager B draft a message for them
```

## 2026-11-27 · Review a vendor chat reply

Owner → coordinator · Claude Code · editorial redaction

```text
[vendor reply summarized: the vendor provided customer references for independent follow-up.]
```

## 2026-11-27 · Make the reference inquiry more general

Owner → coordinator · Claude Code · prompt

```text
Hazlo mas general como que si ellos nos dieorn com referencia uds y que simplemente queriamos saber si primero si lo utilizan yh que como les fnuciona con booking y expedia
```

## 2026-11-27 · Record that references have not replied

Owner → coordinator · Claude Code · prompt

```text
I sent them but they have not responded.
```

## 2026-11-27 · Review a vendor follow-up

Owner → coordinator · Claude Code · editorial redaction

```text
[vendor reply summarized: the vendor followed up on the evaluation and outstanding questions.]
```

## 2026-11-27 · Ask about proposing a call after testing

Owner → coordinator · Claude Code · prompt

```text
and said like after that we will keep testing and if we decided is there a way we can connect in a zoom meeting or do you think that is weird or is that normal?
```

## Worker reports and verification

- 2026-11-26 · Worker → coordinator · **W8 — Conflict and switch preparation.** Added conflict review and test-mode switch preparation. The migration-order follow-up put it after first-run setup. Commit `00c91e6`.

- 2026-11-27 · Worker → coordinator · **W9 — Second sandbox connector.** Implemented a shared-sandbox path and fictional checks. A sandbox result does not establish a production connection. Commit `c67ea46`.
