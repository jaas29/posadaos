# Deploy and operate PosadaOS

Use the [installation guide](INSTALL.md#production-self-host) to deploy the Next.js app on Netlify with Supabase Auth and PostgreSQL. The following procedures apply to that deployment and to equivalent installations running the built web app with `pnpm start`.

## Environment and rollout

| Mode | Use |
| --- | --- |
| `POSADA_ENV_MODE=local` | Local Supabase slots, fixtures, loopback providers and destructive demo commands. |
| `POSADA_ENV_MODE=staging` | Isolated hosted rehearsal against approved test accounts. |
| `POSADA_ENV_MODE=live` | Real-data database, HTTPS and production credentials for explicitly enabled providers. |
| `POSADA_DEMO_MODE=1` | Set before building a public demo. Displays a fictional-data banner and disables provider activity. Use a separate fixture-only project. |

Set the Supabase URL and publishable key before building. Keep setup, provider and database secrets in server-only configuration. Scope build and function variables to the intended hosted deployment. Disable public signup, configure HTTPS redirect origins, and verify owner and reception permissions. See the [Netlify Next.js guide](https://docs.netlify.com/build/frameworks/framework-setup-guides/nextjs/overview/) and [Netlify environment variable scopes](https://docs.netlify.com/build/environment-variables/overview/).

For an update, record the app revision and expected migration set, rehearse on an isolated copy, and make a verified pre-deploy backup. Review `pnpm exec supabase db push --dry-run` before applying migrations. Deploy the matching build and smoke-test sign-in, Today, the calendar, reports and role restrictions. If a deploy fails, return to a web build compatible with the applied schema, or restore into an isolated freshly migrated target and rehearse switching over. Keep the original database available until the replacement has been verified.

## Hosted fictional demo

Use a separate, empty Supabase project in `staging` and set `POSADA_DEMO_MODE=1` before building. To load the fictional accounts, link that demo project and apply `pnpm exec supabase db push --include-seed`, then unlink. Supabase's hosted Auth settings are configured separately from the local config. Disable public signups and configure redirects for the demo origin.

The demo seed has public credentials, including an owner account. Use fictional data only. Visitors can change the demo data, so plan how to reset the dedicated database. Leave outbound providers and setup credentials unset.

## Backups and recovery

| Command | Behavior |
| --- | --- |
| `pnpm db:backup` | Writes `schema.sql`, `data.sql` and `manifest.json` to ignored backup storage. The manifest records migration versions, row counts and checksums. `--out-dir DIR` selects a different destination. |
| `pnpm db:restore --from DIR` | Verifies checksums and migration compatibility, rebuilds the selected local slot without demo data, applies the backup in a transaction and checks row counts. Omit `--from` to use the latest slot backup. |
| `pnpm db:backup:verify` | Rehearses backup, reset, restore and sign-in against fictional data. It replaces data in the selected slot. |

Inject a privileged direct or session-pooler connection URL into `POSADA_REMOTE_DB_URL` from a secret store. Run `pnpm db:backup --db-url-env POSADA_REMOTE_DB_URL --allow-remote`. Docker and a running local slot are required because the scripts use PostgreSQL 17 tools in its container. Pass credentials through the environment and keep dumps encrypted with limited access. A remote restore requires the same explicit opt-in, matching migrations and an empty target with no users or reservations.

Schedule backups at a frequency that meets your recovery needs and rehearse restores regularly. Backups exclude sessions, refresh tokens and one-time tokens. After a restore, sign in again and verify permissions, reservation totals, folios, imports and any outstanding jobs before resuming processing.

## Worker and authenticated callbacks

The trusted database connection is also used by the [first-run page](INSTALL.md#first-run-setup). For installations using provider callbacks or background processing, run `pnpm worker:start` as a supervised, long-lived Node.js process with restart and graceful shutdown. Netlify hosts the web app. Run the persistent worker on a host that supports long-lived processes. A web-only installation with file imports does not require it for normal desk workflows.

Apply the migrations before provisioning the dedicated `posada_runtime` login. The role starts as `NOLOGIN` and has narrowly granted queue, intake and reconciliation access. Use a rotated password and restrict database access to the required web and worker hosts. Keep it separate from staff roles and database superusers.

| Setting | Purpose |
| --- | --- |
| `POSADA_RUNTIME_DB_URL` | Server-only PostgreSQL URL using the dedicated runtime role. Use `posada_runtime` for a direct connection or `posada_runtime.<project-ref>` with the Supabase shared session pooler. |
| `POSADA_RUNTIME_DB_CA_FILE` | Optional PEM certificate authority file for private trust. Otherwise use system trust. |
| `POSADA_RUNTIME_DB_POOL_MAX` | Per-process pool size from 1 to 10. Default 4. Budget connections across all instances. |
| `POSADA_ENV_MODE` | Explicit `staging` or `live` for hosted callbacks and workers. |

The runtime verifies TLS certificates and hostnames. Omit SSL options in the database URL. Choose a reachable endpoint. Supabase direct endpoints normally require IPv6 unless IPv4 access is explicitly enabled. Supply runtime configuration to the worker and the web functions that handle setup and callbacks. Staff sessions continue to use user-scoped Supabase clients. [Supabase connection modes](https://supabase.com/docs/guides/database/connecting-to-postgres)

```bash
pnpm runtime:check
pnpm jobs:status
pnpm worker:start --once
pnpm worker:start
```

Configuration checks do not connect to a provider. Inspect queue backlog and expired leases and rehearse ambiguous sends, duplicate callbacks and worker recovery with test accounts. Expired import uploads can be pruned with `pnpm imports:cleanup`, a bounded maintenance command. See the [integration contracts](INTEGRATIONS.md) before enabling a provider.
