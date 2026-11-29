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

The trusted database connection is used by the [first-run page](INSTALL.md#first-run-setup), hosted direct bookings, authenticated callbacks and the worker. Use the [online worker](#11-online-worker) for a small Netlify deployment. For self-hosted queue processing, run `pnpm worker:start` as a supervised Node.js process with restart and graceful shutdown. Normal desk workflows and file imports can run without a worker.

Apply the migrations before provisioning the dedicated `posada_runtime` login. The role starts as `NOLOGIN` and has narrowly granted queue, intake and reconciliation access. Use a rotated password and restrict database access to the required web and worker hosts. Keep it separate from staff roles and database superusers.

| Setting | Purpose |
| --- | --- |
| `POSADA_RUNTIME_DB_URL` | Server-only PostgreSQL URL using the dedicated runtime role. Use `posada_runtime` for a direct connection or `posada_runtime.<project-ref>` with the Supabase shared session pooler. |
| `POSADA_RUNTIME_DB_CA_FILE` | Optional PEM certificate authority file. Supabase database hosts use the bundled public root by default. Other hosts use system trust. |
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

## 11. Online worker

Use Supabase Cron and `pg_net` to call the Netlify route `POST /api/worker/tick` every five minutes. Each tick admits one signed invocation for the installation, processes up to eight durable jobs and plans eligible availability, rate and restriction jobs for the next batch. The application gives a tick 25 seconds and uses a 90-second database lease to prevent concurrent work. Signatures expire after 60 seconds and admitted signatures cannot be replayed. Inbound callbacks enqueue work and then acknowledge it. Inspect the job queue to diagnose missed or ambiguous deliveries.

### Set up the schedule

1. Apply the release migrations using the [installation guide](INSTALL.md#production-self-host). Provision the restricted `posada_runtime` login as described above. For the IPv4-compatible Supabase session pooler use `posada_runtime.<project-ref>` as the user with the port 5432 connection string from **Connect → Session pooler**. Keep SSL options out of the URL. The app verifies TLS using the bundled [public Supabase Root 2021 CA](../src/platform/supabase-root-ca.ts) for Supabase database hosts. Use the system trust store or `POSADA_RUNTIME_DB_CA_FILE` for another PostgreSQL host.
2. Generate a fresh secret with `openssl rand -hex 32`. In Netlify add the server-side `POSADA_RUNTIME_DB_URL`, `POSADA_WORKER_TICK_SECRET` containing the 64 lowercase hex characters, and `POSADA_RUNTIME_DB_POOL_MAX=2`. Set `POSADA_ENV_MODE=staging` for a hosted provider rehearsal or `live` for a real deployment. Keep runtime secrets out of deploy previews and mark them secret in Netlify. Use Functions scope where available. Deploy after setting them. [Netlify environment variables](https://docs.netlify.com/build/functions/environment-variables/)
3. In Supabase Vault create `posada_worker_tick_url` with the canonical HTTPS endpoint, for example `https://hotel.example.com/api/worker/tick`. Create `posada_worker_tick_secret` with the same value you set in Netlify. Run [scripts/worker-cron.sql](../scripts/worker-cron.sql) in the Supabase SQL Editor to install or update the `posada-worker-online` job. Keep the `net` and `vault` schemas outside the exposed Data API. [Scheduling with Vault](https://supabase.com/docs/guides/functions/schedule-functions)
4. In SQL Editor, run `select private.queue_online_worker_tick() as request_id;`. After a few seconds, query `select status_code, timed_out, content from net._http_response where id = <request_id>;` with that ID. HTTP 200 with `completado` means the batch ran. `omitido` means a batch was active or the signature was already admitted. A 401 suggests a signature or clock issue. For a 503, check configuration, database connectivity and tick duration.
5. As owner, open **Canales → Trabajador en línea**. Verify that **Último lote completado** advances on the next scheduled cycle. The timestamp covers the installation. Backlog and attention counts cover the selected property. When migrating from a persistent worker, stop it after verifying the schedule.

The optional [daily reconciliation workflow](../.github/workflows/worker-reconcile.yml) runs `pnpm worker:start --reconcile` for longer provider pulls, Nestiz mirror recovery and full availability refreshes. Enable it only on an isolated fictional staging installation with the intended sandbox connector, by setting `POSADA_WORKER_RECONCILE=1`, `POSADA_ENV_MODE=staging` and its Supabase URL and publishable key in the Actions variables. Supply the restricted `POSADA_RUNTIME_DB_URL` as a secret and set only the relevant connector variables and API secret listed in the workflow. Verify a manual workflow run and check the next online tick. The job enqueues work for the same database.

### Cost and operation

A five-minute schedule is about 8,640 requests in a 30-day month. Using 1 GB of memory and one second of runtime per tick, requests and compute are estimated at about 26 Netlify credits/month. At three seconds average, estimate 74 credits. This excludes staff traffic, bandwidth and deploys. Netlify Free has a 300-credit team cap. Review actual usage and backlog after the first week. Supabase Free projects can pause after inactivity. Resume a paused project in the dashboard and verify the next tick. [Netlify credit rates](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/how-credits-work/) · [Supabase pricing](https://supabase.com/pricing)

Pause the schedule from SQL Editor with:

```sql
select cron.unschedule('posada-worker-online')
where exists (select 1 from cron.job where jobname = 'posada-worker-online');
```

Pause the daily reconciliation workflow too, if configured. Allow active work to finish before rotating secrets. Update Vault and Netlify together for the tick key. Update every process that uses the restricted login if you rotate its password. Redeploy, verify a manual tick, then reapply the scheduler SQL. If a tick timed out, review job status and provider evidence before retrying. If a key is compromised, revoke older deployments carrying it and rotate the runtime login if an older deployment must remain accessible. [Netlify deploy management](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/)

## Email with Gmail SMTP

Use a dedicated, eligible Gmail mailbox with 2-Step Verification and create a 16-character App Password. Inject it on the server and the worker handling email. Gmail sending requires `POSADA_ENV_MODE=live` with demo mode disabled. Use a controlled fixture-only rehearsal and send the test to an address you control. For local development the slot's mail catcher provides a test with no external delivery. [Google App Passwords](https://support.google.com/accounts/answer/185833)

| Variable | Value |
| --- | --- |
| `POSADA_EMAIL_MODE` | `live` |
| `POSADA_EMAIL_ACCOUNT_REF` | A reference you choose, such as `hotel-email` |
| `POSADA_EMAIL_SMTP_HOST` | `smtp.gmail.com` |
| `POSADA_EMAIL_SMTP_PORT` | `465` |
| `POSADA_EMAIL_SMTP_SECURE` | `true` |
| `POSADA_EMAIL_SMTP_USER` | The full Gmail address |
| `POSADA_EMAIL_SMTP_PASSWORD` | The App Password, as a server-only secret |

Google also supports 587 with STARTTLS. For 587 set `POSADA_EMAIL_SMTP_SECURE=false` and the adapter requires TLS upgrade. Use the same settings for the app and any separate worker. [Google SMTP setup](https://knowledge.workspace.google.com/admin/gmail/send-email-from-a-printer-scanner-or-app)

Deploy with the new configuration. As owner open **Configuración → Cuentas de canal**, add **Correo electrónico** with provider `email`, the same account reference, and the mailbox as the sender. Use an alias only after verifying it in Gmail and adding it to `POSADA_EMAIL_GMAIL_VERIFIED_ALIASES`. Choose **Enviar correo de prueba** and check **Enviado** and actual mailbox receipt. SMTP acceptance confirms the provider accepted the message. The app limits a property to 100 emails per rolling 24 hours, including eligible queued work and test sends. The normal Gmail mailbox receives replies unless you configure the separate signed inbound relay. [Integration contract](INTEGRATIONS.md#guest-messaging) · [Gmail sending limits](https://support.google.com/mail/answer/22839)
