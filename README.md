# PosadaOS

**The front desk for a small independent hotel.** PosadaOS is an MIT-licensed property management system with a Spanish staff interface and an optional Spanish/English guest booking page. Owners can run a complete fictional hotel day locally before configuring their own property.

![Today board at the fictional Hotel Demo Volcán](docs/screenshots/01-hoy.png)

## Run the demo

Allow about five minutes with Node.js 22.13+, pnpm 11.28.9, Docker running and the Supabase images already downloaded. The first install may take longer while it downloads packages and images. Start in a fresh clone and pick an unused slot. The commands below use slot 0 and replace that slot's database with fictional records.

```bash
pnpm install --frozen-lockfile
pnpm setup:local --slot 0
pnpm db:start
if node -e 'process.exit(require("./package.json").scripts["demo:showcase"] ? 0 : 1)'; then
  pnpm demo:showcase
else
  pnpm demo:day
fi
pnpm dev
```

Open <http://127.0.0.1:3100/ingresar>. Sign in as `propietaria@demo-volcan.test` with `Demo-Posada-2026`. Open **Hoy** for arrivals, choose a stay in **Calendario**, then ask **Asistente** “¿Qué llegadas hay hoy?”. The local assistant works with fixtures and requires no model key. Stop the web process with Ctrl+C and shut down the database with `pnpm db:stop`. [Installation guide](docs/INSTALL.md)

## What you can do

| Workflow | What it covers | Preview or guide |
| --- | --- | --- |
| Reservations and rates | Manage stays, room assignments, check-in and checkout. Set dated prices and restrictions. | [Calendar screenshot](docs/screenshots/03-calendario.png) · [stay screenshot](docs/screenshots/04-reserva.png) |
| Housekeeping and operations | Track room turns, maintenance and blocks. Add tours or transfers, record folio payments and export occupancy and revenue reports. | [Housekeeping screenshot](docs/screenshots/02-limpieza.png) |
| Guest messages and assistant | Review conversations, send a staff-approved email, or ask the assistant to draft a reply or prefill a form. | [Reply draft screenshot](docs/screenshots/05-asistente.png) · [assistant question screenshot](docs/screenshots/06-preguntas.png) |
| Direct bookings | Open an owner-controlled booking page for selected room types and a CRC rate plan. Accept requests or confirm at submission. | [Direct booking guide](docs/DIRECT-BOOKING.md) |
| Imports and switching | Preview Cloudbeds reservation workbooks, reconcile imported records and review overlaps when rehearsing a channel switch. | [Integration guide](docs/INTEGRATIONS.md) |

## How it works

```mermaid
flowchart LR
  Staff[Owner and reception] --> App[Next.js web app]
  Guests[Guest booking page] --> App
  App --> Auth[Supabase Auth]
  App --> DB[(PostgreSQL and durable jobs)]
  App --> Assistant[Optional suggestion-only assistant]
  Cron[Supabase Cron] -->|Signed tick| Worker[Online worker]
  Worker <-->|Claim and finish jobs| DB
  Worker --> Providers[SMTP and test channel adapters]
```

PostgreSQL transactions prevent room overlaps and enforce room-type capacity, including simultaneous requests. PostgreSQL access policies scope staff to their property and role. The assistant reads authorized data and drafts suggestions. Staff submit ordinary forms that recheck permissions, inventory and prices. [Architecture](docs/ARCHITECTURE.md)

## Example monthly cost for a small hotel

| Component | Starting cost | What to budget for |
| --- | --- | --- |
| PosadaOS | US$0 | MIT-licensed software. Allow time for setup, upgrades and backups. |
| Netlify Free | US$0 | The app and worker share 300 monthly credits with the rest of the Netlify team. [Netlify plans](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/credit-based-pricing-plans/) |
| Supabase Free | US$0 | Auth, PostgreSQL and Cron. The plan includes 500 MB of database storage. Budget for your own backups and account for inactivity pauses. [Supabase pricing](https://supabase.com/pricing) |
| Optional email and AI | US$0 for local fixtures | Live SMTP follows your mailbox plan. Hosted models are optional and metered by the model provider. |
| Optional channel manager | Separate vendor quote | Sandbox connectors ship with this release. Production access, setup, OTA commissions and any vendor fees are separate. |

A small staging installation can fit the free allowances. Actual costs depend on traffic, database size, retention and function duration. See the [deployment guide](docs/DEPLOY.md) for a worker usage estimate and operating checks.

## Limits and next steps

- Direct booking currently uses CRC and payment at arrival. Open sales only when PosadaOS controls inventory and staff can coordinate other channels. Online payments and processor refunds use a simulator. Fiscal invoicing is outside this release.
- Nestiz is test-only and Aiosell uses a shared sandbox. Direct Booking.com and Expedia connectivity and WhatsApp still require provider access and verification. Gmail SMTP supports outbound sending. Inbound replies require a separate relay to the signed callback.
- Start with a fictional property and verify your role permissions, provider recovery and restore procedure before using real records. See the [roadmap](docs/ROADMAP.md), [deployment guide](docs/DEPLOY.md) and [v1.1.0 release notes](docs/RELEASE-v1.1.0.md).

## Built with coding agents

Claude Code and Codex worked on scoped tasks in separate Orca worktrees. The coordinator combined the changes and verified joined-up workflows against fictional data. The [class project report](docs/PROJECT-REPORT.md) covers the decisions and evidence. [Prompts and working examples](docs/PROMPTS.md)

[Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT License](LICENSE)
