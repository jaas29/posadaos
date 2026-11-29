# PosadaOS prompt archive

**Purpose:** keep a reviewable record of project prompts and reusable assignment prompts for the course.  This archive separates prompts actually received/sent from templates that are only proposed for future use.

**Recovery note (2026-11-02):** this file was created after the conversation hit a usage limit. It records the user prompts visible in the restored conversation and links to committed worker briefs that were used for supervised assignments. Older conversation turns that are not present in the restored context cannot be reproduced verbatim. In particular, the exact text of the original P01 terminal handoff is not in the checked-in report; its receipt and scope are recorded in STATUS.md and P01 report. No reconstructed text below is presented as that missing literal prompt. Future dispatched task briefs should remain committed under `docs/dispatch/` before launch.

## 1. User prompts actually available in the restored conversation

### 1.1 Coordinator handoff (received 2026-10-30; verbatim from the available prompt)

> Take full ownership as the PosadaOS development coordinator in this main integration checkout. the owner explicitly said on October 30: "If it is ready lets start lets put claude code and codex to work", accepting the documented plan for Claude Code and Codex in separate Orca worktrees and continued task assignment. Target November 20 (21 days). Read AGENTS.md, PLAN.md, docs/STATUS.md, TASKS.md, ARCHITECTURE.md, ACCEPTANCE.md, INTEGRATIONS.md and ORCA.md. The code repository was initialized at seed commit [identifier or secret]; no application exists at seed time.
>
> IMPORTANT actual launch already happened; DO NOT create a duplicate bootstrap:
> Claude Code owns P01 in [local path]
> branch [private branch]
> full worktree ID [runtime ID]::[local path]
> agent handle [runtime ID]
> prompt receipt handed-to-terminal
> repo ID [runtime ID]
> runtime app 1.4.244, ID [runtime ID].
> That bootstrap is a normal direct handoff, with no Run/Task/Dispatch. Never fabricate lifecycle settlement for it. Claude has sole delegated ownership of application scaffolding, contracts, initial SQL, auth, UI, manifests, CI and README/setup. It must commit and report docs/reports/P01.md; it does not merge itself or edit docs/STATUS.md or docs/discovery/. Do not touch its files or concurrently scaffold the app.
>
> Your first independent work is P00: author useful owner configuration/input checklists and submission-ready payment/messaging/[external URL] eligibility packets under docs/discovery/, grounded in existing facts and current official docs. No outreach, account creation, credentials, paid purchase or asserted approvals. Keep this a bounded practical deliverable, then review the actual P01 result. Own docs/STATUS.md and record these launch receipts now. Keep source and fictional fixtures public-safe; never read/copy the real workbook during bootstrap. The portable 16-header export schema is already in INTEGRATIONS.md.
>
> Coordinate Claude using the exact known handle and current Orca CLI guides. First notify it of your coordinator handle/mailbox and ownership without resubmitting the bootstrap task. Follow appropriate read/check/ask/reply commands; respect live/unverifiable/exited and never duplicate an agent based only on an empty wait or stale observation. Inspect commits, reports and actual checks rather than claiming a busy/idle label proves completion.
>
> When P01 finishes, inspect its diff and tests, resolve concrete blockers, integrate and verify the tracer on main. You are authorized to implement scoped integration fixes and local dependency/setup checks. Keep real-database, login, booking, calendar and conflict checks honest; missing Docker or credentials must not be described as passing. If an infrastructure blocker requires the owner, ask concisely while continuing useful independent work.
>
> After a VERIFIED integrated P01 baseline, load the installed orchestration/placement guides and coordinate supervised P02 inventory and P03 calendar tasks, Claude Code and Codex in isolated worktrees, using the documented ownership/dependency gates. Reuse the finished bootstrap agent only through a supported, explicit safe transition; otherwise leave it idle and start the actual bounded feature workers without duplicating its unfinished work. One owner for shared schema/contracts/dependencies; merge reviewed small results and move to ready tasks. Follow every required completion/reuse/release rule from live Orca guides. You have full coordinator ownership of local development and subsequent waves within PLAN.md, not merely a review assignment.
>
> Keep machine/usage/approval blockers and exact next steps in STATUS.md; core workflows use synthetic data and suggestion-only product AI. No paid services, terms acceptance, public push/publication, live deployment/cutover, live guest communications or real charges/refunds without action authorization. Do not silently drop any R01-R15 requirement or treat a simulator as a live feature. Honor the user's configured model defaults. Proceed now and keep recoverable progress; do not stop after just acknowledging this handoff.

### 1.2 Owner-access answer (received 2026-10-30; verbatim)

> Ahora mismo no lo puedo hacer dejalo como pendiente.

This keeps the payment gateway, email provider and WhatsApp mode pending. Do not treat the lack of an answer as approval or block unrelated local development.

### 1.3 Restored-coordinator request (received 2026-11-02; verbatim)

> Lats time we hit the usage limit working on this projkect. So please chekc and analyze where we finished what was our last thing we made. Also a big task for you is that i need to recall all the prompt ive used so far and the ones i will be keep using for doping this project. The professor want us to keep every prompt that we used for this project. So try to recall and save in a .md file all the prompts used and the ones to keep usig just for assignemnt puposes

### 1.4 Orca reminder received repeatedly (same text; one copy retained)

> You have 1 new orchestration message after delivery [runtime ID], which you have not acknowledged. If you no longer have it, run `orca orchestration check --run [runtime ID]` to see it again; once it is handled, run `orca orchestration check --run [runtime ID] --ack [runtime ID]`.

The delivery was recovered, its P07 status message reviewed, and the delivery acknowledged. The next FIFO batch was handled separately.

The same reminder was repeated again in a later turn. Current Orca runtime check returned an empty inbox (`count: 0`, no delivery ID); the named delivery was not present to acknowledge again.

### 1.5 Coordinator continuation request (received 2026-11-02; verbatim)

> So lets continue worling. Orchestarte both agents or create new ones however you think is better and keep working on the project pls.

This authorized continued coordination and new independent workers where appropriate. It did not authorize bypassing usage limits, duplicating unfinished work, or external/live actions.

### 1.6 Run-inbox reminder (received 2026-11-02; verbatim)

> You have 1 orchestration message. Run `orca orchestration check --run [runtime ID]`.

The inbox was checked; the P06 completion was processed and the subsequent P10 heartbeat delivery was recorded and acknowledged after updating `docs/STATUS.md`.

### 1.7 Vault-session prompts (received 2026-11-05; verbatim)

Prompts from 2026-11-03 and 2026-11-04 (the Claude-agent waves) were not archived at the time and are not recoverable from this session; their outcomes are in `docs/STATUS.md`.

> continue anything missing from PosadaOS

Outcome: P19 finished and merged, P21 regression, README/STATUS refresh, draft release report (`d78365d`).

> how can i run localhost to see

> did the data went through

(The user pasted `pnpm demo:reset` output; the reset succeeded with 2 properties, 7 rooms, 0 reservations.)

> lets redesign the PosadaOS completely app. I dont really like it at all. So using the ui-ux-pro-max skill lets redesign it completely. but first act a senior web designer and ask me questions of how i want it to look and recommendations.

Design-interview answers (user selections, recorded as decisions): balanced daily use and demo; warm and local feel; grouped left sidebar; rainforest green + lava orange; Hoy home with arrivals/departures, room status board, numbers strip, messages with AI drafts; color-coded calendar with side panel; AI assistant available in context on every page; mockups first; light mode first (dark later); comfortable density; subtle demo badge. Brief: docs/design/REDESIGN-BRIEF.md.

> Bro do a deeply research in this software [external URL] I think is similar of what we want to do. So check everything it has, how it wokrs. use /reverse-engineer-anything if needed. Explore their UI design. And give me a complete report

Outcome: competitive teardown published as a private Artifact; takeaways recorded in the vault project memory.

> bro there is something i forgot to tell you. Are you still saving all the prompt?? on our docs section for promts.md

Outcome: this section added; prompts are to be archived here going forward.

> bro i need you to look at all the apps similar than cloudbeds and see how they manage the live provider connections. And try to find any interesting gap or hidden way to do it. Of course if the only one is paying find the cheapest one and best one. If there is something like crazy we could do to do it tell me also, try to find a solution for it. Also tell codex this same task with a better prompt so both of you guys investigate at the same time pls

> so explain more the a channel-management product api is it actually good ?

> my question is like why you recommend the whatsaapp stff and then the payment thing? Sow e woulkd need a channel-management product + two more things???

> what would be like the best case scneario and the cheap one for us. Create a codex agent and ask them the same. Like if you were in my position what should i do.

> Now the best one if i just want it for my family hotel

> bro lets see with cloudbeds api and all that stuff like what we can do so yuou have more info. Liek lets get advantage because we may not even change the cloudbeds for like in a while. But i want to have a nice version to rpesent the class

> Cloudbeds punishes careless integrations. Going over its request limits can block the hotel's own Cloudbeds account, and after more than two violations API access is gone permanently. So we use the instant notifications, check rarely, and slow every request down. explain more this

> for now posadaos will run in my computer and i live in the usa and the hotel is in costa rica

> what if we do it ust when i want to see it. lIke yes a sincornizar every time i want to see it. Would that be dangerous? Like lets say i dont open posadaos for a month and then i try to sincronizar con cloudbeds would there be a lot of request or that would count as 1?

> okay tell me how to look at cloudbeds api and see if we can access it

> one question do hotel using cloudbeds use their api key or not???

### 1.8 Vault-session prompts (received 2026-11-06; verbatim)

> Bro in what stage are we in the PosadaOS project what are we missing or where we are to continue working on that

Outcome: status check of main, STATUS, the release draft, the redesign brief and the Cloudbeds decision.

> About the design you saw mews how they dont have liek a strong color like our green in there. I would like something like that more default not specific to the pilot hotel. Also maje everything flow nicer every screen like it looks not that much creative. BUt yes I can say is way better than the one we have right now. Act as a profesional designer on webnsites and ask me questions if needed.

Design-revision answers (user selections, recorded as decisions): neutral look with a per-hotel accent color (default blue, changeable in Configuración), black main buttons; personality through smooth motion and a standout calendar; flow fixes for disconnected screens and too many boxes; light sidebar. Supersedes the forest/lava "warm and local" direction in the 2026-11-05 brief.

> I like it more but now i feel really overwhelm once i get in. I dont want the person working feel that way stress just looking at the UI [screenshot]. Make it calmer. Thats my opinion, what do you think ??

Outcome: Hoy rebuilt around one next task; one black button; rooms, messages and numbers folded away; shorter menu; softer calendar colors; less motion.

> It is actually terrible i dont like ti at all. I like more even the first version with the green sidebar. Please act as the best web designer in this world and make it how you think could be the best way to make it pls

Outcome: dropped the sparse neutral direction. New mockup: colored sidebar (hotel color, default green), warm canvas with white cards, Plus Jakarta Sans, a "Tu día" time ribbon, everything visible at a glance.

> This is how cloudbeds looks like [screenshot] like main panel. I am not snhowing you the people names those are the black boixes for

Outcome: compared the dashboard with the mockup; awaiting the user's direction.

> 1. NO the guests doint tell us.
> 2. Familiar but i like to be our product unique too. So not that damiliar

Outcome: removed the time ribbon, after the owner explained the arrival-time workflow. Hoy now uses clickable counts with progress marks, a guest table, an assistant line, a cleaning-priority list and a 14-room map, on fictional data.

> Yes pls start building

Outcome: started rebuilding the real app from the approved mockup, on branch [private branch].

> where can i see the password?

> I like it way more. So whats next?

Outcome: user approved the rebuilt Hoy; next steps listed.

> So look i need this project to be in my resume as soon as possible like not done but to have abig part just in case i apply and they see it and ask me.

> i wont put in progress. I want to have the important functionalities almpst working like the AI and that stuff

> what do i do here? [screenshot]

> listo

Outcome: user added an Anthropic API key locally (never in chat or git); first live assistant evaluation run.

> lets do the cloudbeds sync give me how to see the API thing pls

> [screenshot]

> bro what if i just dowload the csv data everyday to keep it wokring?

> [screenshot] ??

> [screenshot]

> [screenshot]

> [screenshot]

> [screenshot]

> i downloaded it

> bro lets keep moving on the next thign we will figure out this later i need this on my resume as soon as possible

> please contninue

> so we can do it public is my family hotel that fine. And eys pelase remove all claude lines. Do not co author claude pls.

### 1.9 Vault-session prompts (received 2026-11-09; verbatim)

The 2026-11-07 audit-repair prompts (Orca run, A–E) were not archived here during that session.

> Lets work on PosadaOS project please give me the exact step in where we are.

Outcome: status check only. Latest work is `[private branch]` (A–E audit repairs on top of the redesign), unmerged and unpushed.

> so do we have a repo alreayd or i need to create it ?

Outcome: no GitHub repo exists yet and no remote is configured; the owner creates it.

> It is private first so dont worry of cleaning the docs yet. this is the repo link i just created. So please push everything BUT REMMEBER DO NOT APPEAR AS A CO AUTHOR. [private repository URL]

Outcome: `main` fast-forwarded to the audit work and pushed to the private GitHub repo. No co-author trailers; the only contributor is the owner. Doc cleanup is deferred until the repo goes public.

> so what is missing if none please i want to try it with the hotel csv and everything

Outcome: gap check for a private real-data trial. The Oct 27 export matches the importer's 16 columns. The Nov 6 full-history export is missing 5 of them. A private slot, the real room inventory and the provider accounts are still needed.

> so lets do the export first tell me which one to toggle on [screenshot] [screenshot]

> [screenshot]

Outcome: leave every filter off; pick the 16 importer columns in the Columnas step.

> [screenshot] [screenshot] [screenshot] [screenshot] [screenshot] let me know which one

> [screenshot]

Outcome: the 17 selected columns are the 16 importer columns plus "Nombre o número de habitación"; nothing else needed.

> it is now in downloads yes

> 1. [property configuration omitted]
> 2. [property currency omitted]

Decisions: the owner confirmed property configuration and source currency. [Property details omitted.]

> 1. what do you meann how i get thta?
> 2. [property configuration omitted]

Decision: the owner confirmed occupancy limits. Outcome: step-by-step instructions for the split export.

> whyy until 2028 ?? and hwy you need them separately instead of eveyrthing?

Outcome: explained the requested export range and that the 5,000-row limit per file is PosadaOS's own rule.

> yes why not? raise it

Outcome: in the private trial checkout only (uncommitted), raised MAX_IMPORT_ROWS to 10,000 and patched the slot-18 import_apply_batch cap and the local statement_timeout (8s to 120s). The repo keeps 5,000.

> [screenshot] what i do here?

> [screenshot]

> [screenshot]

> [screenshot]

Outcome: the importer reconciled inventory across the whole property after each row and exceeded statement timeouts. The private rehearsal moved reconciliation to the end and set aside a conflicting record. The repository still needed a scoped reconciliation fix and a test. [Import counts and booking details omitted.]

## 2. Worker assignment prompts used

The following are the committed, task-specific briefs used as source prompts for supervised worker assignments. Read the whole file for exact scope, ownership, constraints, and acceptance criteria; do not substitute this index for the live Orca preamble.

| Task | Assignment brief | Notes |
|---|---|---|
| P02 inventory/reservation mutations | docs/dispatch/P02.md | Codex; completed and integrated locally. |
| P03 Spanish reservation workspace | docs/dispatch/P03.md | Claude Code; completed and integrated locally. |
| P04 guests/stay lifecycle | docs/dispatch/P04.md | Claude Code; completed and integrated locally. |
| P05 dated pricing/restrictions | docs/dispatch/P05.md | Claude Code; completed and integrated locally; live rates/channel publication remain open. |
| P06 housekeeping/maintenance | docs/dispatch/P06.md | Claude Code; worker rehearsal and coordinator integration are complete locally; hotel policy remains pending. |
| P07 folios/ledger | docs/dispatch/P07.md | Codex; active Dispatch preserved at its usage limit; coordinator sent a same-Dispatch resume/checkpoint prompt, no completion accepted. |
| P10 conversation/inbox foundation | docs/dispatch/P10.md | Claude worker outcome succeeded at `70f8810`; canonical local foundation integrated and verified on synthetic slot 0; no provider access. |
| P13 channel contracts and durable inbox/outbox worker | docs/dispatch/P13.md | Initial worker and retry-safety follow-up succeeded (`4bd2c4f`, `9bc9ecd`); lock-order review found SQL deadlocks and a new isolated follow-up is active. Proposal/worker code remain unintegrated; DB acceptance/providers pending. |
| P01 bootstrap | P01 report and launch receipt | Original prompt was a direct terminal handoff and was not preserved verbatim in the available records; do not invent it. |

P00 was coordinator-owned discovery work, not a worker Dispatch. Its scope and evidence are documented in STATUS.md and the discovery packet.

### 2.1 Coordinator follow-up instructions actually sent (2026-11-02)

These are additional task prompts sent after the linked assignment briefs. Orca preambles and lifecycle IDs are intentionally not copied into this public-safe archive.

**P04 canonical migration handoff:**

```text
Coordinator integrated the corrected P04 schema and generated types on main as a395dfa (supabase/migrations/20261102154000_p04_guests_stays.sql). It is applied in main local slot 0; db:lint passed, typecheck passed, unit tests 30/30, existing integration suite 42/42. Please cherry-pick a395dfa into your assigned branch, remove the proposal auto-apply and untyped finance shim, inspect your branch diff, then run your canonical migration integration/E2E/db:lint/build checks in isolated slot 3. Keep ownership boundaries; don't edit coordinator docs or shared migration/types. Report exact commands/results and any concrete migration issue. Do not send completion until accepted P04 checks pass.
```

**P04 migration-header follow-up:**

```text
Small follow-up to my previous message: a395dfa is the canonical migration/types commit. I corrected only its top SQL comment (the copied proposal header was inaccurate) in f9ba7f7; no SQL behavior changed, and db:lint still passes. Please cherry-pick both a395dfa and f9ba7f7 in order, or cherry-pick f9ba7f7 which depends on a395dfa. Continue your isolated slot-3 canonical checks as described.
```

**P05 accepted-price and slot-4 decision:**

```text
Approve the accepted-price seam with these constraints. P05 may finish the rates proposal and implement its rate module/UI/tests in its assigned files; do not edit P02 reservation files or canonical migrations/generated types. After reviewing the proposal, I will own and publish the shared migration/contracts that extend reservation create/change. The booking transaction must acquire the inventory authorization lock first, then lock the referenced rate plan FOR SHARE, recompute the quote using the SQL authority, and require outcome=quoted plus exact currency, total_minor, AND accepted_rate_plan_revision equality. A price or rate revision mismatch returns price_changed for staff re-acceptance; restricted/pending/missing configuration returns price_unavailable with useful violations. Store an immutable snapshot for each newly accepted or repriced stay item at the reservation revision; don't rewrite snapshots on later rate edits or unrelated note/assignment changes. Legacy/import prices remain separate evidence with no fabricated rate plan. Keep the TS/SQL parity check. Resource check is good: three minimal stacks use under 1 GiB combined in 6 GiB Colima, host has 19 GiB free. You may configure and start only your isolated Supabase slot 4 (pnpm setup:local --slot 4; app/API/DB ports from the slot script). Do not reset or migrate slots 0/2/3. Report actual slot-4 setup, schema, parity and test results; this is local-only, not provider/live acceptance.
```

The header-only P04 migration correction and follow-up that points to its commit are documented in STATUS.md. The accepted-price interface decision is in the P05 boundary decision.

**P07 bounded checkpoint request** (`[runtime ID]`; sent after observing the exact terminal's low-usage warning):

```text
```

**P07 resume/checkpoint message** (`[runtime ID]`; exact text is in P07 resume brief):

The terminal still showed the configured usage-limit notice, and the Dispatch remained unsettled. I asked the same worker to resume only if usage was available, process queued mail, finish and report its existing task, or preserve the work and send an exact checkpoint/blocker if still blocked. I explicitly prohibited a duplicate worker or false success claim.

**P10 placement correction** (`[runtime ID]`; the earlier status message had a shell-quoting error and is not represented as verbatim):

```text
Correction to my previous note: the shell expanded the setup command in my message and ran it from the main checkout. I restored main to slot 0 and confirmed the non-secret slot settings. The P10 worktree currently has no local environment file. Please run pnpm setup:local --slot 6 from the P10 worktree only. Do not start Supabase or apply proposal SQL before my approval.
```

**P10 database hold** (`[runtime ID]`):

```text
I see the slot-6 start and demo reset running. I had held DB start pending in my placement message, so please let this canonical-only reset finish safely, then stop only slot 6 with its backup from this worktree and report the applied migrations. Do not apply P10 proposal SQL or perform any further DB start/reset until I approve. Continue independent code and unit-test work while waiting; tell me if the run fails.
```

**P10 offline continuation after slot stop** (`[runtime ID]`):

```text
Coordinator stopped only posada-slot-6 with backup retained after confirming the completed reset applied canonical migrations only through 20261102171000_p10_messaging_permissions; there is no P10 schema. Please continue independent implementation and unit checks without DB access. Do not restart slot 6 or apply proposal SQL until explicit approval. Tell me if you need a specific shared interface.
```

**P10 proposal review decision** (`[runtime ID]`; reply to question `[runtime ID]`):

```text
Deny the current P10 rehearsal request. This does not retroactively approve the rolled-back compile that occurred before the question. I reviewed the draft; revise it to: (1) namespace source-event dedupe by channel and test same-channel replay/conflict plus cross-channel same-ID independence; (2) validate and bound normalized inbound body, sender and attachment metadata at the function boundary with documented limits and explicit validation outcomes; (3) map concurrent first-draft creation at the unique index to the documented conflict and add focused evidence. No P10 schema was persistently applied; slot 6 has only canonical migrations. Stop only posada-slot-6 with backup now, continue independent code and unit work offline, and commit the revised proposal before sending a new ask. Wait for explicit coordinator approval before any further DB start, proposal compilation or application.
```

**P10 revised slot-6 rehearsal approval** (`[runtime ID]`; reply to question `[runtime ID]`):

```text
approve. This applies only to revised proposal commit 95aea04 on fictional slot 6. You may start only posada-slot-6, apply the proposal through the P10 test helper, and run the assigned integration, E2E, db-lint, check and build evidence. Include the requested same-channel replay/conflict, cross-channel key independence, bounded attachment/body validation, first-draft race, permissions and property-isolation checks. The earlier rollback-only compile is not acceptance evidence. Do not edit canonical migrations/types or touch slots 0–5. If the proposal changes after 95aea04, stop and ask again before applying. Stop slot 6 with backup after rehearsal and report exact results, failures/skips and remaining limits. No provider/live messages or real data.
```

The P13 source prompt is the complete committed brief in docs/dispatch/P13.md, sent with Orca Task `[runtime ID]` / Dispatch `[runtime ID]`. Start receipt `[runtime ID]` confirms accepted input and observed turn start on Claude's configured default model; no model override was supplied. Exact terminal and branch are in STATUS.md. Retry-safety and lock-order follow-up briefs are P13-followup.md and P13-lock-order.md, with current receipts and the exact lock-order steering note in STATUS.md and [[identifier or secret].md](dispatch/[identifier or secret].md).

### 2.2 P10 worker completion outcome (2026-11-02)

The P10 completion body and worker evidence are recorded in STATUS.md and the worker's P10 report. The source assignment remains docs/dispatch/P10.md. The worker's report is evidence for its slot-6 proposal rehearsal only; canonical local integration and checks are separately recorded in P10 coordinator integration report. No provider/live acceptance is claimed. The completion delivery was reviewed and the settled terminal retained for an explicitly requested follow-up.

## 3. Assignment prompt template for future project tasks

**This is a reusable template, not a prompt already sent.** Copy it into a new `docs/dispatch/Pxx.md`, fill every bracket, review ownership/dependencies, then use that file as the source for one Orca Task/Dispatch. Do not override the configured model defaults.

```text
Task: [Pxx — title]
Baseline commit: [verified commit]
Target result: [one concrete outcome]
Target files / module: [paths]
Owned files: [exclusive scope]
Shared files requiring coordinator ownership: [contracts/schema/types/manifests/layout/etc.]
Inputs and frozen public interfaces: [links and signatures]
Dependencies: [verified prerequisite commits and blocked dependencies]
Constraints: [domain/security/privacy/accessibility and do-not-touch boundaries]
Acceptance IDs: [Axx / Rxx]
Observable checks: [exact commands and journeys; distinguish local/provider-test/live]
External gates: [exact missing access; do not claim approval]
Report: docs/reports/Pxx.md

Read AGENTS.md, PLAN.md sections 1–3, docs/STATUS.md, docs/TASKS.md, the
relevant docs/ARCHITECTURE.md interfaces, docs/INTEGRATIONS.md for provider
work, and the named docs/ACCEPTANCE.md checks. Confirm branch/worktree and
inspect current implementation/scripts before editing. Implement only this
task in the assigned isolated worktree. Keep fixtures fictional and secrets
out of tracked files, prompts, logs and reports. Product AI is suggestion-only.
Use ordinary authenticated module interfaces; revalidate authorization,
revision and current data on submission. Do not edit shared contracts,
migrations, generated types, manifests, common layout or another module's
tables unless this Dispatch names that change and one owner. Ask the coordinator
for shared changes, including affected callers and a proposed migration.
Use the live Orca preamble and current CLI guides; check follow-ups at required
checkpoints, report exact commands/results and remaining limitations, commit
to this task branch, and send exactly one required completion. Do not merge.
```

## 4. Reusable coordinator/reviewer prompts

**These are templates for future use, not sent prompts.**

### Evidence-based review and integration

```text
Review [task/commit] against [acceptance IDs] and the current public interfaces.
Inspect the complete diff and worker report. Verify ownership boundaries,
migration/type generation, authorization, failure behavior, idempotency and
privacy. Run only the relevant documented checks on the assigned fictional
local environment and report exact results. Do not infer success from worker
status labels. Identify concrete defects and fix only scoped integration
issues, preserving unrelated work. Integrate only after the evidence supports
it; record the integration commit, actual test mode, remaining limitations and
next owner in docs/STATUS.md. Keep all R01–R15 visible.
```

### Usage-limit recovery / checkpoint

```text
Resume from the current main checkout without restarting completed work.
Inspect git status/log, docs/STATUS.md, active Orca Run deliveries, worker
commits/reports, and the actual configured checks. Preserve the exact live,
unverifiable, or exited state. Process every Orca delivery before acknowledging
it; answer blocking questions and make a supported reuse/retain/release choice
only after valid settlement. Summarize the last verified commit, what changed,
what remains in flight, exact blockers and next concrete actions. Continue
independent authorized work; never duplicate an unfinished task or claim a
simulated/provider/live check as another mode.
```

### Safe provider discovery packet

```text
Prepare a submission-ready eligibility/access packet for [provider] using
current official documentation. Separate confirmed facts, unknown owner inputs,
eligibility, required evidence, fees/terms still to be confirmed, and an exact
draft for the account owner to review/send. Do not contact the provider, create
an account, accept terms, enter credentials, spend money, or claim approval.
Link primary sources with retrieval date and leave unavailable details pending.
```

### P06 coordinator decision (2026-11-02)

> P06 Part A is approved for compilation/rehearsal in assigned fictional slot 5 only; this is not canonical migration approval. Coordinator owns canonical SQL, generated types and shared interfaces. Part B is approved with the constraints recorded in `docs/decisions/P05-accepted-price-boundary.md`: readiness is effective from a property-local date and reads are as-of that date; out-of-service then qualifying open turnover need then latest explicit readiness then unknown; only the explicit readiness function can resolve eligible turnover needs; a linked task, if supplied, must be a completed cleaning task for that same property/room; readiness does not release inventory blocks. P06 must use the reservation module for block reads and writes. `setInventoryBlock` retains its existing `reservations.manage` requirement; no permission widening. Coordinator is adding a property- and range-scoped active-block read through that module, protected by existing `reservations.view` RLS. Keep unknown/unavailable readiness visible until the canonical migration exists, and recompile any changed proposal only in slot 5 before requesting coordinator review.

> Follow-up approval: Revised proposal `967c020` may be applied and rehearsed in full (Part A + Part B) on P06's fictional slot 5 only. This does not canonicalize the SQL or authorize using any other database. Report task/readiness/permission/history/turnover/block precedence and rollback checks separately.

### P10 assignment prompt (2026-11-02)

The P10 Orca Task uses the self-contained assignment committed at docs/dispatch/P10.md. That brief is the exact reusable assignment source; its Task/Dispatch receipts are recorded in `docs/STATUS.md` after launch. It authorizes only fictional local inbox/draft work. Provider adapters, account changes, paid services, terms acceptance and live sends remain outside scope.

## 5. Prompt handling rules for this project

- Preserve the assignment brief in `docs/dispatch/` before worker launch and the actual result in `docs/reports/` after completion.
- Keep live Orca preambles, IDs, credentials, private guest data, raw exports and secrets out of this public-safe archive. Store lifecycle receipts in `docs/STATUS.md` or Orca, not in reusable prompt examples.
- Record user corrections/decisions that change project scope, but do not turn unanswered questions into assumptions.
- When editing a prompt, retain the prior committed version in Git history or add a dated revision note; don't silently rewrite the evidence of what was assigned.
- Use the exact prompt appropriate to the task. These templates do not authorize external outreach, paid services, provider terms, public publication, deployment, live guest communication, or real financial actions.
