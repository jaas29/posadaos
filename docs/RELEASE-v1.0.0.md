# PosadaOS v1.0.0

November 26, 2026.

## Included

- A Spanish-language front desk with daily arrivals and departures, a reservation calendar, room assignments and moves, and check-in and checkout.
- Guest profiles and stay history, room types and dated rate restrictions, and housekeeping, maintenance, and out-of-service room tracking.
- Folios with charges, recorded payments, adjustments and reversals, plus occupancy and financial reports with CSV exports.
- Tour and transport requests, confirmations, itineraries and folio charges.
- A guest inbox, local messaging and OTA test workflows, and a Nestiz test-mode connector.
- Cloudbeds XLSX import with preview, room mapping, updates, and reconciliation of imported financial evidence.
- A suggestion-only assistant for hotel questions, replies and form drafts. Staff submit actions through ordinary forms.
- First-run owner and property setup, staff roles and property isolation, backup and restore tools, and an installable fictional demo.

## Verification

The rehearsal used a fresh allow-list export with one local Git root commit, the fictional demo and a separate blank-database pass. The [installation guide](INSTALL.md) has the setup and reset commands.

On 2026-11-26, verification ran on macOS 26.6.2 (arm64), Node.js 22.20.0, pnpm 11.28.9, Colima with Docker Engine 29.5.2, Supabase CLI 2.122.0, PostgreSQL 17.11 and Chromium via Playwright 1.64.1. Slot 12 used the app port 3112 and the local PostgreSQL port 55242. Provider checks used fictional fixtures, the local mail catcher and local fakes.

| Command | Result | Wall time |
| --- | --- | --- |
| `pnpm oss:export --out "$oss_output" --init-git` | Verification snapshot exported 529 files plus its manifest, with 0 unapproved findings. | 1.27 s |
| `git --version`, `node --version`, `corepack --version`, `pnpm --version`, `docker info --format '{{.ServerVersion}} {{.Architecture}}'` | Prerequisites available. | 0.42 s |
| `pnpm install --frozen-lockfile` | Locked dependencies installed. | 3.14 s |
| `pnpm exec supabase --version` | Pinned version 2.122.0. | 2.06 s |
| `pnpm setup:local --slot 12` | Configured slot 12. | 0.37 s |
| `pnpm db:stop --no-backup` | Cleared the disposable slot before the cold start. | 3.74 s |
| `pnpm db:start` | Initialized an empty local stack and applied migrations and seed. | 25.02 s |
| `pnpm db:status` | Confirmed the app and database ports for slot 12. | 1.18 s |
| `pnpm demo:day` | Reset and populated the fictional demo. | 16.05 s |
| `pnpm exec playwright install chromium` | Chromium available. | 0.84 s |
| `pnpm dev` | Development server ready. | 0.91 s |
| `curl --fail --silent --show-error --output /dev/null --write-out '%{http_code} %{time_total}' http://127.0.0.1:3112/ingresar` | HTTP 200. | 3.78 s |
| `node --input-type=module` with a Playwright smoke script | Documented demo owner signed in and reached `/hoy` for Hotel Demo Volcán. | 2.46 s |
| `pnpm demo:reset` | Restored baseline fictional fixtures for the regular suites. | 14.52 s |
| `pnpm check` | Formatting, lint and type checks passed. 419 unit tests passed, 1 export-policy case skipped. | 26.42 s |
| `pnpm db:lint` | No schema errors. | 1.45 s |
| `pnpm test:integration` | 291 passed, 7 blank-database cases skipped. | 45.72 s |
| `node scripts/supabase.mjs cli db reset --local --no-seed` | Applied migrations to a blank database for integration tests. | 13.67 s |
| `POSADA_TEST_FIRST_RUN=1 pnpm test:integration tests/integration/first-run.test.ts` | 8 passed. | 2.20 s |
| `node scripts/supabase.mjs cli db reset --local --no-seed` | Recreated the blank database for the browser test. | 12.85 s |
| `POSADA_TEST_FIRST_RUN=1 POSADA_SETUP_TOKEN=token-ficticio-pruebas-instalacion pnpm test:e2e tests/e2e/first-run.spec.ts` | 1 passed. The installer created the first owner and property, signed in and opened room settings. | 18.93 s |
| `pnpm demo:reset` | Restored fictional fixtures before the full browser suite. | 14.51 s |
| `pnpm test:e2e` | 98 passed, 1 blank-database case skipped. The route audit covered all 48 fixture entries. | 6 min 9.41 s |
| `pnpm eval:assistant` | 37/37 passed with the offline fixture provider. | 0.63 s |
| `pnpm build` | Production build passed. | 4.53 s |
| `pnpm db:stop` | Supabase stopped on slot 12 and the app port was free. | 1.84 s |

The rehearsal exposed three clean-install issues. The default Corepack shim directory was read-only on the verification host, so the guide checks for the pinned pnpm version first and gives a user-writable shim option. Immediately after a blank reset, PostgREST was still reconnecting and the first-run integration run had 4 passes and 4 failures in 1.26 s. The integration test waits briefly for that specific connection error to clear before checking first-run availability. The initial full browser suite had 97 passes, 1 skip and 1 failure in 4 min 56 s. Its route audit needed a manifest that was absent from the first export. The public export includes the 48 route entries used by the audit.

## Known limitations

- Online payment collection and processor refunds use a simulator. Live payments require an approved processor account, a live implementation and account-specific verification.
- Email stays in a local mail catcher during development. Live email and WhatsApp require provider accounts, credentials and verified callbacks. OTA traffic in the local tests uses fakes. Live OTA requires an approved account or connectivity agreement and mapping and verification for the property.
- Nestiz runs in test mode only. Direct live Booking.com and Expedia connectivity is unavailable in this release.
- Hosted first-run setup requires the server-only `POSADA_RUNTIME_DB_URL` using the dedicated PostgreSQL role. The app accepts `posada_runtime` for direct connections and `posada_runtime.<project-ref>` for the Supabase shared session pooler. Provision the role after migrations, use verified TLS, and remove the setup token after creating the first owner and property. [First-run setup](INSTALL.md#first-run-setup)
- The offline assistant evaluation uses deterministic fixtures. Hosted inference requires a model account and separate verification. Fiscal invoicing is outside the release.

## Upgrade and back up

Keep a verified pre-upgrade backup and record the app version and migration set. Rehearse schema changes and restore on an isolated copy, review the migration dry run, and deploy the matching app build. After upgrading or restoring, check staff access, reservations, balances and outstanding jobs.

Use `pnpm db:backup` on a local slot or the documented remote backup procedure for hosted data. Keep encrypted copies of database backups and back up external files and objects separately. Restore into a compatible isolated database and validate it before switching traffic. [Deployment and recovery](DEPLOY.md#backups-and-recovery)

## License

PosadaOS is available under the [MIT License](../LICENSE). Hosting and provider accounts have their own terms.
