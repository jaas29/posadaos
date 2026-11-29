# Install PosadaOS

## Local prerequisites

- Git and Node.js **22.13 or newer**. Corepack is optional when the pinned pnpm version is already available.
- The pnpm version pinned in [package.json](../package.json), currently **11.28.9**. Run `pnpm --version` inside the checkout. If the pinned version is already available, use it. Otherwise, run `corepack enable pnpm` to let Corepack select the pinned version. If the Node installation directory is read-only, use the user-writable shim directory below.
- A running Docker-compatible engine. Docker Desktop and OrbStack work for local development. On macOS with Homebrew, Colima is an alternative.

```bash
brew install colima docker
colima start --cpu 4 --memory 6
docker info
```

```bash
mkdir -p "$HOME/.local/bin"
corepack enable --install-directory "$HOME/.local/bin" pnpm
export PATH="$HOME/.local/bin:$PATH"
pnpm --version
```

Allow several gigabytes of free disk space for the Supabase images. The initial setup uses the network to download dependencies, images and Chromium. Next.js also fetches the app's Google Fonts during a build. The Supabase CLI is pinned as a project dependency. After installing dependencies, check it with `pnpm exec supabase --version`. The local database commands use that CLI with the checkout's slot configuration.

## Install from a fresh clone

1. Copy the clone URL from your PosadaOS repository and replace the example below.

   ```bash
   git clone <repository-url> posada-os
   cd posada-os
   pnpm --version
   pnpm install --frozen-lockfile
   ```

2. Select an unused local slot. Use slot 0 if this is your only local checkout.

   ```bash
   pnpm setup:local --slot 0
   pnpm db:start
   ```

   Setup checks prerequisites and writes the slot into the ignored `.env.local` file. Starting the database starts local Supabase and fills in its URL, keys and local test settings. Use `pnpm db:status` to confirm which endpoints belong to the checkout.

3. Load data and start the web application.

   ```bash
   if node -e 'process.exit(require("./package.json").scripts["demo:showcase"] ? 0 : 1)'; then
     pnpm demo:showcase
   else
     pnpm demo:day
   fi
   pnpm dev
   ```

   Use `pnpm demo:showcase` when it is present. The `pnpm demo:day` fallback resets the selected slot and builds a fictional hotel day. Use `pnpm demo:reset` for the baseline seed. Use a disposable slot for all demo commands.

4. Open <http://127.0.0.1:3100/ingresar> for slot 0. The following accounts are defined in [the fictional seed](../supabase/seed.sql). All three use `Demo-Posada-2026` for local development only.

   | Email | Role | Property |
   | --- | --- | --- |
   | `propietaria@demo-volcan.test` | Owner | Hotel Demo Volcán |
   | `recepcion@demo-volcan.test` | Reception | Hotel Demo Volcán |
   | `recepcion@demo-lago.test` | Reception | Posada Demo del Lago |

Stop the web process with Ctrl+C. Run `pnpm db:stop` to stop Supabase for this slot while keeping its local data.

## Slots and test runs

Slots are integers from 0 to 19. Each slot `N` has a Supabase project ID of `posada-slot-N`, an app port of `3100 + N`, an API port of `55001 + 20 × N` and a PostgreSQL port of `55002 + 20 × N`. Use a different slot for each parallel checkout on the same host. Use the repository's `pnpm db:*` scripts for local operations so they pick up the slot settings.

Run the checks from a configured checkout. Integration and browser suites use the local database. Use a disposable slot, stop its dev server before the browser suite and leave external provider credentials unset. Reset to the baseline fictional fixtures before the regular suites.

```bash
pnpm demo:reset
pnpm check
pnpm db:lint
pnpm test:integration
pnpm exec playwright install chromium
pnpm test:e2e
pnpm eval:assistant
pnpm build
```

`pnpm check` runs formatting, lint, type checks and unit tests. Browser tests build and start the production app on the slot port when it is free. The default assistant evaluation uses deterministic fixtures.

### Test a blank installation

The first-run browser test requires a disposable **slot 12**. Set up a fresh checkout for that slot and start its database as above with `pnpm setup:local --slot 12` and `pnpm db:start`. Its app URL is <http://127.0.0.1:3112>. Stop any dev server for that checkout first.

```bash
pnpm exec playwright install chromium
node scripts/supabase.mjs cli db reset --local --no-seed
POSADA_TEST_FIRST_RUN=1 pnpm test:integration tests/integration/first-run.test.ts
node scripts/supabase.mjs cli db reset --local --no-seed
POSADA_TEST_FIRST_RUN=1 POSADA_SETUP_TOKEN=token-ficticio-pruebas-instalacion pnpm test:e2e tests/e2e/first-run.spec.ts
pnpm demo:reset
```

Each reset replaces the selected local database. The first two apply migrations without loading the fictional seed. The first-run integration test briefly waits for the local PostgREST connection to recover after the reset. The browser test creates an owner and property, and the final reset restores the baseline demo for regular tests. The ordinary integration and browser commands skip the cases that require the blank database.

## Production (self-host)

The app can run on Netlify Free with a Supabase Free database for a small trial. Use a fresh PostgreSQL 17 project and keep real-data projects separate from demos and staging. Check quotas, inactivity pausing and backup responsibilities before choosing a hosting plan. [Netlify plans](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/credit-based-pricing-plans/) · [Supabase pricing](https://supabase.com/pricing)

1. On the release checkout, install dependencies and apply the schema from the project administrator's terminal. Replace the project reference with the target from Supabase.

   ```bash
   pnpm install --frozen-lockfile
   pnpm exec supabase login
   pnpm exec supabase link --project-ref <project-ref>
   pnpm exec supabase db push --dry-run
   pnpm exec supabase db push
   pnpm exec supabase unlink
   ```

   Review the dry run before applying. Omit `--include-seed` for a real-data database.
2. Connect the release branch to Netlify and select the Next.js framework. The repository config uses Node 22, `pnpm build` and `.next`. Configure `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` for builds and functions. Set `POSADA_ENV_MODE=live` for the production site and leave `POSADA_DEMO_MODE` and outbound provider credentials unset for the initial deployment.
3. In Supabase Auth, disable public signups. Set the Site URL to the site's HTTPS origin and allow the required redirects on that origin. Configure the first-run secrets below before deploying.
4. Deploy the app, then use the first-run page to create the owner and property. Sign in as the owner, configure the inventory and rates, and provision a reception account in **Configuración → Personal**. Check that reception can perform its daily work and that owner-only screens are denied.
5. Set up scheduled backups. With Docker and a disposable Supabase slot running on the backup host, inject the remote direct or session-pooler connection string into `POSADA_REMOTE_DB_URL` using your secret store. Run the command below. Keep encrypted copies outside the database host and rehearse restoration into an isolated local slot.

   ```bash
   pnpm db:backup --db-url-env POSADA_REMOTE_DB_URL --allow-remote
   ```

For restore behavior, worker configuration and provider validation, see [deployment](DEPLOY.md) and [integrations](INTEGRATIONS.md). Use the [online worker](DEPLOY.md#11-online-worker) on Netlify for queue processing and the [Gmail SMTP steps](DEPLOY.md#email-with-gmail-smtp) when enabling outbound email.

## First-run setup

**First owner and property (added in v1.0).** Use this page on a new installation before creating any users or properties. The seeded local demo already has an owner and property.

1. After applying migrations, provision the dedicated `posada_runtime` database login described in [deployment](DEPLOY.md#worker-and-authenticated-callbacks). As a database administrator in an interactive `psql` session, run `\password posada_runtime` to set its password, then run `ALTER ROLE posada_runtime LOGIN;`. Configure the verified-TLS `POSADA_RUNTIME_DB_URL` for the web app's server functions. Use `posada_runtime` as the direct database username or `posada_runtime.<project-ref>` with the Supabase shared session pooler. The first-run form requires this trusted connection even when no provider worker is running. Confirm the hosting runtime can reach the endpoint before starting setup.
2. Generate a strong, random `POSADA_SETUP_TOKEN` and set it as a server-only secret for the deployment's functions. Open `/bienvenida` on the deployed site over HTTPS. Enter the token and the first owner's and property's details in the setup form.
3. Sign in with the new owner account. Remove the setup token from the hosting environment and redeploy after setup. If you provisioned the runtime connection solely for setup, you can remove it as well.
