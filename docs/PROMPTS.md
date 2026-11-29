# PosadaOS prompt archive

**Public-safe edition · 2026-11-27**

The owner used prompts to state hotel workflows, make product decisions, and authorize the next tasks. The coordinator turned those requests into scoped briefs and sent them through Orca to Claude Code and Codex workers in isolated worktrees. Workers tested their assignments, returned evidence to the coordinator, and left integration decisions to the coordinator.

Entries are grouped by phase and ordered by date within each prompt sequence. Work overlapped across phases. The headings describe each entry’s purpose. Prompt wording retains the original spelling where readable and uses brackets for redactions. Report summaries are editorial and identify the implementation or review commit when known. These historical prompts include instructions that were valid only for their original task.

## Contents

- [Planning and coordination](prompts/01-planning.md) · Product direction, the bootstrap handoff, restarting after usage limits, and the deferred CRM.

- [P01–P20 build](prompts/02-build.md) · Worktree assignments for the first installable build, with the worker’s verification evidence.

- [UI redesign](prompts/03-redesign.md) · Owner feedback and the ten Bosque redesign briefs, from shared components through integrated route checks.

- [Audits](prompts/04-audits.md) · Five repair briefs and the reports on imports, AI, inbox accuracy, hosted runtime, and integrated operation.

- [Real pilot and import](prompts/05-pilot-import.md) · From choosing export filters to fixing currency on a repeat import. Operational data and attachments are omitted.

- [Hosting](prompts/06-hosting.md) · Free-tier hosting, the owner’s verification questions, and reception access.

- [Channel-manager research and sandboxes](prompts/07-channel-research.md) · Public research, sandbox boundaries, and the owner’s questions about testing while the existing system remains authoritative.

- [Open-source release preparation](prompts/08-open-source.md) · The two-repository decision, clean install, export scanning, and CI stabilization.

- [Worker, email, switch-day matching, and direct booking](prompts/09-operational-features.md) · The owner authorized four parallel implementation briefs with explicit operational limits.

- [Class preparation](prompts/10-class-prep.md) · The owner’s presentation brief and the assignments for a fictional demo, documentation, this archive, and public export.

- [Earlier archive and templates](prompts/earlier-archive.md) · Original recovered prompts, coordinator follow-ups, and reusable templates.

## How prompts were written

- **Assign one owner.** The P03 brief says “Owned files” and identifies the calendar and reservation route slices.

- **Give the worker something observable to prove.** The CI follow-up asks the worker to make the folio fit a 320 px viewport and retain the assertion.

- **Use fictional fixtures.** W14 requires a “fully local” channel demo with “NO real network calls, no real keys.”

- **Report test scope honestly.** W9 requires a sandbox and keeps live operations outside the assignment.

## Coverage and redactions

The source inventory read 48 matching Codex transcripts, 12 Claude Code transcripts, the project Orca records, and the checked-in briefs and legacy archive. An initial pass found 364 nonempty candidates, including automated notifications. Filtering those and applying the revised redaction rules left 295 candidates, 148 automatically redacted, and 232 after exact deduplication. The phase chapters preserve 127 reviewed prompt entries or redacted summaries, plus the complete earlier archive with 67 quoted blocks (including templates and follow-ups). Counts refer to text candidates, so an Orca spec, duplicate transcript turn, or legacy archive may cover the same prompt.

Omitted material includes automated notifications, duplicate handoffs, pasted logs, private export and property details, and raw vendor messages. Vendor replies are described in one line. Bracketed screenshot markers are text only. The exact original P01 handoff remains unavailable. The earlier archive records which old conversation turns were already missing at its previous checkpoints. The visible source record ends while class-prep workers are still active. The owner is referred to by role throughout this edition.

For the public export, the property appears as “the pilot hotel,” provider negotiations use generic labels, and hosted addresses and identifying details are removed. Commit references refer to the original development history.
