# Class preparation

[Prompt archive](../PROMPTS.md)

The owner’s presentation brief and the assignments for a fictional demo, documentation, this archive, and public export.

## 2026-11-26 · Review remaining work before the class deadline

Owner → coordinator · Claude Code · prompt

```text
Okay so i need to see what is missing like inspect what is missing because i need to have this project finsih and i want to make at good as possible.
```

## 2026-11-27 · Plan the class presentation, demo, and archive

Owner → coordinator · Claude Code · prompt

```text
So now lets prepare my class tihngs. So my plan is to show as demo the hotel side you know. Maybe with a lot of fictional data so they can see a good functionality if we can show how the channel manager works that would look good. And like prepare and make as good as possible the open source one. Because i need to present htis in 2 days. Also i need to update all the docs from our version and maybe the open source too. I need to have one version with as much of prompts as possible for the professor to see. Also i need to do a presentation for monday where i wil be explaining like the app that we made like whats its main goal what it is for. Mostly explain the hotel situation, how we could we instead os spending more than 250 dollars per mont the hotel would be paying like only maz 40 dollars for the channel manager and the booking system and then we will be showing a demo of it. So i want you to make some slides as you would like to explain the project. Also make like a script of how i could do it with the demo later what to show. So make a planning of all of those things and then  sent miultiple codex agents to make the work.
```

## 2026-11-27 · W14 — Class demo hotel with rich fictional data + channel manager showcase (slot 16)

Coordinator → worker · Dispatch preserved in transcript · prompt

```text
# W14 — Class demo hotel with rich fictional data + channel manager showcase (slot 16)

Goal: a 10-minute live classroom demo of the hotel side of PosadaOS on a local machine, full of believable FICTIONAL data, including a visible "channel manager" moment (an OTA booking arriving and availability/rates being pushed).

Owned files: `scripts/demo-showcase.ts` (new), `scripts/demo-channel.ts` (new), small helpers under `scripts/lib/demo/` (new), `package.json` script entries only, `docs/DEMO.md` (new), `docs/screenshots/demo/*` (new). You may read but should not change product code; if a tiny product fix is required to make the demo work, keep it minimal, tested, and listed in the report.

Build:
[tabular data omitted]
2. `pnpm demo:channel` — the channel-manager moment, fully local: configure the property's channel account in **channel manager B sandbox mode against a local fake** OR the existing fake OTA servers in the repo (check `tests/` and `src/modules/channels` for fakes/simulators; NO real network calls, no real keys). The script, step-by-step with clear console narration: (a) shows/pushes availability+rates (ARI) for the next days and prints what the "channel manager" received; (b) delivers a new fictional Booking.com reservation via the inbound webhook path so it appears in PosadaOS (Hoy/Reservas/Canales) after a worker pass (`pnpm worker:start --once` or the same code path), and the room count published to OTAs drops by one; (c) optionally a modification + cancellation. Make it idempotent/re-runnable during a rehearsal and print the URLs to open.
3. Optionally show the switch-day page (Canales → proveedor → cambio) with a prepared dry-run having a couple of matches and one item for review, if achievable within the fictional data.
4. `docs/DEMO.md`: exact setup commands (from a clean clone: install, db:start, demo:showcase, dev server URL), logins, and a minute-by-minute click path for a 8–10 minute demo: Hoy → Calendario → a reservation (folio, payment) → Operaciones (housekeeping) → Importar (Cloudbeds batch with review) → Canales + `pnpm demo:channel` live → Reportes → Asistente IA (suggestion-only; works without a key? document both) → Reservas directas page in a guest tab (enable it for the demo property only). Include a "if something breaks" reset line.
5. Take fresh 1440×900 screenshots of each demo stop with Playwright into `docs/screenshots/demo/` (fictional data only).
6. Add a Playwright smoke (`tests/e2e/demo-showcase.spec.ts`, may be skipped unless `POSADA_DEMO_SHOWCASE=1`) or a script check that verifies the showcase loads Hoy with arrivals and that demo:channel creates the reservation.

Acceptance: from a fresh slot, `pnpm demo:showcase && pnpm demo:channel` completes < 3 minutes; Hoy, Calendario, Reportes look full; the OTA booking visibly appears; screenshots committed; docs/DEMO.md complete; pnpm check green.
## Common rules (all class-prep workers, 2026-11-27)
- Read AGENTS.md, PLAN.md, docs/STATUS.md first. Base: branch [private repository] at d4103a7 (main == same code; PRs #1–#3 merged: online worker, Gmail SMTP, switch-day matching, direct booking page, Supabase root CA).
- Deadline: the owner presents this project to a university class in ~2 days. Prefer finished, verified, polished work over breadth. Report honestly what is not done.
- PRIVACY (hard rule): never read, copy or quote real hotel/guest data. Do NOT open `private storage/`, `.backups/`, `[local path]`, macOS Keychain, or the hosted Supabase/Netlify. Never run anything against the hosted database. All data you create is fictional (reserved domains like `.test`/`.invalid`, phone `+506 0000 ...`).
- Local database: use ONLY the slot given in the title (W15/W16: no database needed; if you must, use slot 18) (`POSADA_SLOT=<n>` in this worktree's .env.local via `pnpm db:start`). Never touch slot 10 (private trial). Stop your slot when done (`node scripts/supabase.mjs stop` or equivalent).
- Commits: author is the configured git user. NEVER add Co-Authored-By or any AI attribution line to commits or docs metadata. Small, descriptive commits. Do not push, do not open PRs, do not publish anything public.
- Run `pnpm check` before reporting. Run the narrowest relevant integration/e2e tests on your slot. Report commit SHA, checks run with results, and anything left open.
- Stay inside your owned files; if you must touch a file owned by another worker, keep the edit minimal and say so in the report.
```

## 2026-11-27 · W15 — Bring the private project docs up to date + final release report (no DB needed)

Coordinator → worker · Dispatch preserved in transcript · prompt

```text
# W15 — Bring the private project docs up to date + final release report (no DB needed)

Goal: every top-level doc reflects the current state (after PRs #1–#3, 2026-11-27) so the professor can read the private repo and understand what exists, how it was built and what is pending.

Owned files: `README.md`, `PLAN.md` (status/§8/§9 notes only, not scope rewrites), `docs/STATUS.md`, `docs/PILOT.md`, `docs/TASKS.md`/`TASKS.md` (whichever exists), `docs/ARCHITECTURE.md`, `docs/ACCEPTANCE.md` (status column/notes only), `docs/REPORTS.md`, new `docs/reports/RELEASE-2026-11-27.md` (supersedes RELEASE-DRAFT.md; mark the draft as superseded at its top), new `docs/reports/GAP-REVIEW-2026-11-27.md` (update of the 2026-11-25 one). Do NOT edit docs/PROMPTS.md (W16), docs/DEMO.md (W14) or anything under oss/ (W17).

Content to cover (verify each claim in code/migrations/git log, do not invent):
- What shipped since 2026-11-25: Cloudbeds import updates/cancellations/room numbers; channel manager A test-mode connector + conflicts + switch mirroring; channel manager B shared-sandbox connector; online worker (Supabase Cron + pg_net → signed /api/worker/tick every 5 min, Supabase root CA pinning); Gmail SMTP email (test send verified by the owner); switch-day matching (owner window, dry run, review); public direct booking page (off by default, pay on arrival); first-run setup; open-source export tooling and public v1.0.0.
- Pilot state, described generically (no guest data, no credentials, no hosted project ref/URLs beyond what the repo already documents): hosted pilot online on free tiers, running alongside Cloudbeds with periodic export imports, nightly backups, worker + email live, direct booking deliberately off, channel manager not yet chosen (channel manager B vs channel manager A; open questions: missed-booking retries, Expedia future bookings, references).
- Cost picture (from docs/research/CHANNEL-MANAGER-OPTIONS.md and DEPLOY.md §10–11; cite): free-tier hosting, channel manager US$10–20/month, payments deferred (ONVO/Tilopay research). Owner states the current Cloudbeds cost is over US$250/month; present it as the owner's figure.
- Requirement table R01–R15 with honest status (local / hosted / real-world evidence / pending outside approval), release definition PLAN §8 check, test counts from the latest CI (≈456 unit, ≈305+ integration, ≈104 browser — re-run `pnpm check` and count what you can locally; label CI figures as such).
- How it was built: coordinator + Claude Code/Codex workers via Orca in worktrees, briefs in docs/dispatch, reports in docs/reports — link, don't duplicate W16's prompt archive (link to docs/PROMPTS.md).
- Remaining work / roadmap (F01 CRM, payments, WhatsApp, channel manager go-live, direct booking go-live, hotel Gmail, password rotation as an owner security task phrased generically).
Keep Spanish/English consistent with each file's current language. Check every relative link resolves (write a tiny link check or use an existing one). pnpm check (format) green.
## Common rules (all class-prep workers, 2026-11-27)
- Read AGENTS.md, PLAN.md, docs/STATUS.md first. Base: branch [private repository] at d4103a7 (main == same code; PRs #1–#3 merged: online worker, Gmail SMTP, switch-day matching, direct booking page, Supabase root CA).
- Deadline: the owner presents this project to a university class in ~2 days. Prefer finished, verified, polished work over breadth. Report honestly what is not done.
- PRIVACY (hard rule): never read, copy or quote real hotel/guest data. Do NOT open `private storage/`, `.backups/`, `[local path]`, macOS Keychain, or the hosted Supabase/Netlify. Never run anything against the hosted database. All data you create is fictional (reserved domains like `.test`/`.invalid`, phone `+506 0000 ...`).
- Local database: use ONLY the slot given in the title (W15/W16: no database needed; if you must, use slot 18) (`POSADA_SLOT=<n>` in this worktree's .env.local via `pnpm db:start`). Never touch slot 10 (private trial). Stop your slot when done (`node scripts/supabase.mjs stop` or equivalent).
- Commits: author is the configured git user. NEVER add Co-Authored-By or any AI attribution line to commits or docs metadata. Small, descriptive commits. Do not push, do not open PRs, do not publish anything public.
- Run `pnpm check` before reporting. Run the narrowest relevant integration/e2e tests on your slot. Report commit SHA, checks run with results, and anything left open.
- Stay inside your owned files; if you must touch a file owned by another worker, keep the edit minimal and say so in the report.
```

## 2026-11-27 · W16 — Complete prompt archive for the professor (private full + public-safe edition)

Coordinator → worker · Dispatch preserved in transcript · prompt

```text
# W16 — Complete prompt archive for the professor (private full + public-safe edition)

Goal: the professor wants to see as many of the prompts used to build PosadaOS as possible. Produce a well-organized, chronological archive of prompts: the owner's prompts to the coordinator agents, coordinator → worker briefs, and worker reports summaries.

Sources you may read (read-only):
- `docs/PROMPTS.md` (existing archive, keep its content), `docs/dispatch/*.md`, `docs/reports/*.md`, git log messages.
- Orca orchestration records: `orca orchestration run-list --json`, `orca orchestration task-list --json` (and any task/dispatch show commands, `--full`) — these contain the exact worker specs (W1–W13 etc.).
- Coding-agent session transcripts on this machine: `[local path]` (Claude Code) and `[local path]` (Codex) — extract ONLY user-role prompt text and worker spec text, not tool outputs.

PRIVACY — mandatory redaction before anything is written to the repo: the transcripts contain real hotel data, people's names, emails, phone numbers, passwords, API keys, DB URLs, tokens, project refs, file paths with real data, and screenshots. Write an extraction script `scripts/prompts-archive.mjs` that (1) extracts candidate prompts into a git-ignored staging folder outside the repo or under `private storage/prompts/` (git-ignored; create the folder, do not read other `.private` content), (2) applies redaction rules (emails, phones, URLs with credentials, `postgres(ql)://`, keys/tokens patterns like `sk-`, `nz_`, `sb_`, `eyJ`, 16+ char random strings, passwords in text, Supabase refs, guest names in pasted data, `.xlsx` content, pasted email bodies from vendors), (3) replaces pasted third-party messages (vendor emails/WhatsApp) with a one-line summary `[vendor reply summarized: …]`, and (4) drops image attachments (note `[screenshot]`). Then MANUALLY review the output; when unsure, redact. The owner's own name "the owner" may stay; the hotel name may appear in the private edition only.

Deliverables:
[tabular data omitted]
2. `oss/overrides/docs/PROMPTS.md` (+ `oss/overrides/docs/prompts/...` if used) — public-safe edition: same structure, but hotel name → "the pilot hotel", no vendor names in negotiations beyond public pricing research, no hosted URLs, no people other than "the owner (the owner)". It must pass `oss/scan-patterns.txt` (run the scanner the exporter uses on these files). Coordinate allowlisting by adding the paths to `oss/allowlist.txt` only (W17 owns other oss files; mention the edit in your report).
3. A short "How prompts were written" section: patterns that worked (owned files, acceptance, fictional data rule, honest reporting) with 3–5 short examples.
Report counts (prompts extracted/kept/redacted) and any sources you could not access. pnpm check green. Owned files: docs/PROMPTS.md, docs/prompts/**, scripts/prompts-archive.mjs, oss/overrides/docs/PROMPTS.md, oss/overrides/docs/prompts/**, .gitignore (only if needed), oss/allowlist.txt (append-only lines).
## Common rules (all class-prep workers, 2026-11-27)
- Read AGENTS.md, PLAN.md, docs/STATUS.md first. Base: branch [private repository] at d4103a7 (main == same code; PRs #1–#3 merged: online worker, Gmail SMTP, switch-day matching, direct booking page, Supabase root CA).
- Deadline: the owner presents this project to a university class in ~2 days. Prefer finished, verified, polished work over breadth. Report honestly what is not done.
- PRIVACY (hard rule): never read, copy or quote real hotel/guest data. Do NOT open `private storage/`, `.backups/`, `[local path]`, macOS Keychain, or the hosted Supabase/Netlify. Never run anything against the hosted database. All data you create is fictional (reserved domains like `.test`/`.invalid`, phone `+506 0000 ...`).
- Local database: use ONLY the slot given in the title (W15/W16: no database needed; if you must, use slot 18) (`POSADA_SLOT=<n>` in this worktree's .env.local via `pnpm db:start`). Never touch slot 10 (private trial). Stop your slot when done (`node scripts/supabase.mjs stop` or equivalent).
- Commits: author is the configured git user. NEVER add Co-Authored-By or any AI attribution line to commits or docs metadata. Small, descriptive commits. Do not push, do not open PRs, do not publish anything public.
- Run `pnpm check` before reporting. Run the narrowest relevant integration/e2e tests on your slot. Report commit SHA, checks run with results, and anything left open.
- Stay inside your owned files; if you must touch a file owned by another worker, keep the edit minimal and say so in the report.
```

## 2026-11-27 · W17 — Polish the open-source edition to v1.1.0 (export locally, do NOT publish) (slot 17)

Coordinator → worker · Dispatch preserved in transcript · prompt

```text
# W17 — Polish the open-source edition to v1.1.0 (export locally, do NOT publish) (slot 17)

Goal: the public repo (currently v1.0.0, single commit by "the owner") should showcase the project as well as possible for a class presentation, including everything shipped after v1.0.0, with zero private data. Read `oss/README.md` for how the exporter, overrides and scanner work.

Owned files: `oss/**` (except append-only `oss/allowlist.txt` lines from W16 and its `oss/overrides/docs/PROMPTS.md`/`prompts/**`), `scripts/oss-export.mjs` (only if a fix is needed), `tests/**/oss*` if any.

Do:
[tabular data omitted]
2. Extend `oss/scan-patterns.txt` with new private identifiers to block: the real hotel name and its variants, real room-type label used only by the pilot ("the pilot hotel"), hosted project ref/URL patterns (`*.supabase.co` project refs other than examples, `[hosted URL]`), vendor contact names/phones/emails from the research, Keychain item names. Keep scan-allow minimal.
[tabular data omitted]
4. Run `pnpm oss:export --out <a new empty dir under /tmp or your worktree's ignored tmp> --init-git --author-name "the owner" --author-email "[email]"`, then in the exported dir: `pnpm install`, `pnpm check`, and (on slot 17) db start + first-run + a short e2e smoke, as the previous clean-install worker did (see oss-w6). Confirm the export commit has exactly that author and no co-author/AI trailer. Do NOT push or create any GitHub repo/release.
5. Report: export path, file count, scanner result, checks, and a list of what changed vs v1.0.0. The coordinator will re-export after W14–W16 merge and handle publishing with the owner.
## Common rules (all class-prep workers, 2026-11-27)
- Read AGENTS.md, PLAN.md, docs/STATUS.md first. Base: branch [private repository] at d4103a7 (main == same code; PRs #1–#3 merged: online worker, Gmail SMTP, switch-day matching, direct booking page, Supabase root CA).
- Deadline: the owner presents this project to a university class in ~2 days. Prefer finished, verified, polished work over breadth. Report honestly what is not done.
- PRIVACY (hard rule): never read, copy or quote real hotel/guest data. Do NOT open `private storage/`, `.backups/`, `[local path]`, macOS Keychain, or the hosted Supabase/Netlify. Never run anything against the hosted database. All data you create is fictional (reserved domains like `.test`/`.invalid`, phone `+506 0000 ...`).
- Local database: use ONLY the slot given in the title (W15/W16: no database needed; if you must, use slot 18) (`POSADA_SLOT=<n>` in this worktree's .env.local via `pnpm db:start`). Never touch slot 10 (private trial). Stop your slot when done (`node scripts/supabase.mjs stop` or equivalent).
- Commits: author is the configured git user. NEVER add Co-Authored-By or any AI attribution line to commits or docs metadata. Small, descriptive commits. Do not push, do not open PRs, do not publish anything public.
- Run `pnpm check` before reporting. Run the narrowest relevant integration/e2e tests on your slot. Report commit SHA, checks run with results, and anything left open.
- Stay inside your owned files; if you must touch a file owned by another worker, keep the edit minimal and say so in the report.
```
