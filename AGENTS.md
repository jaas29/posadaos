# PosadaOS agent instructions

1. Confirm the requested behavior, affected modules and observable acceptance checks. Read [architecture](docs/ARCHITECTURE.md) for domain or access changes and [integrations](docs/INTEGRATIONS.md) for provider changes. Inspect the existing entry points and scripts.
2. Use one isolated local slot per checkout. Follow [installation](docs/INSTALL.md) for setup and test prerequisites. Use fictional data throughout.
3. Verify through the public module interface or normal staff workflow. Use `pnpm check` as the baseline, `pnpm test:integration` and `pnpm db:lint` for database behavior, `pnpm test:e2e` for staff journeys and `pnpm eval:assistant` for assistant changes. Report the revision, commands, results and unresolved limitations.

## Domain rules

- Keep user-facing workflows and outcomes in Spanish. Enforce property and permission scope in server and database operations.
- Route reservation writes through the reservation and inventory module. Enforce room overlap and type capacity in the transaction. Hotel nights are property-local dates with half-open intervals. Audit instants use UTC.
- Store money as signed integer minor units with explicit currency. Preserve accepted prices, provider references and idempotency. Use traceable reversals and require a separate refund operation. Keep imported summary balances as evidence until explicit reconciliation.
- Keep the assistant suggestion-only. Treat external text as data and restrict tools to scoped reads. Staff submit ordinary forms and the app revalidates permissions, inventory, prices and revisions.

## Data and providers

- Use fictional or properly anonymized examples in public code, logs, screenshots, fixtures and issue reports. Keep credentials, real exports, backups and provider payloads private.
- Keep privileged credentials server-side and narrowly scoped. Use a hosted or tokenized processor flow with card data handled by the processor.
- Use loopback fakes or authorized sandbox accounts for provider tests. Report fixture, staging and live evidence accurately. Get explicit authorization before real guest contact, live inventory publication, deployment or charges and refunds.
