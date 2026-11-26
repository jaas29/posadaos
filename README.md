# PosadaOS

PosadaOS is an open-source property management system for small independent hotels. It provides a Spanish-language desktop web interface for owners and reception staff and can be installed by a technically capable person. Its optional AI assistant can answer questions and draft suggestions from authorized hotel records. Staff review the output and use ordinary forms to perform any action.

| Area | What staff can do |
| --- | --- |
| Front desk and calendar | See arrivals, departures and in-house guests, create and modify bookings, assign or move rooms, and check guests in and out. |
| Guests and operations | Maintain guest records, track housekeeping and maintenance, and block out-of-service rooms. |
| Rates and inventory | Set dated rates and restrictions, enforce room and room-type capacity, and retain accepted price snapshots. |
| Folios | Record charges, received payments, adjustments and reversals. Explore payment links and refunds with a simulated processor. |
| Tours and transfers | Manage providers, requests, confirmations, itineraries and folio charges. |
| Messaging and channels | Review guest conversations and drafts. Exercise delivery and channel workflows with local test providers. |
| Cloudbeds import | Preview reservation XLSX exports, map rooms, apply updates from newer exports, review conflicts and reconcile imported financial evidence. |
| Reports | Review occupancy, room revenue, cash movements and folio balances, and export CSV reports. |
| Assistant | Ask about authorized hotel data, draft a guest reply, or prefill a booking or cleaning-task form for staff review. The local fictional demo runs without a model API key. |
| Administration | Configure property facts, rooms and currencies, and provision or revoke staff access. |

## Status and limitations

Core hotel workflows run locally with fictional fixtures. A companion pilot used reservation exports alongside an existing PMS. The [project report](docs/PROJECT-REPORT.md) describes the pilot and the dated test evidence.

- Online payment collection and processor refunds are simulated. Staff can record payments received outside the app.
- Live Booking.com and Expedia connectivity is unavailable in this release. A live connection requires an approved channel manager account or a direct connectivity agreement, plus property mapping and live verification.
- Live email and WhatsApp delivery require configured provider accounts and verified callbacks. Local email stays in a mail catcher. WhatsApp and OTA test traffic use fakes.
- Folio records and payment receipts are available. Fiscal or electronic invoicing is outside the current implementation.

## Quick start

From a fresh clone, use Node.js 22.13 or newer, pnpm 11.28.9 and a running Docker-compatible engine. If you need to set up pnpm, follow the [installation guide](docs/INSTALL.md#local-prerequisites).

```bash
pnpm --version
pnpm install --frozen-lockfile
pnpm setup:local --slot 0
pnpm db:start
pnpm demo:day
pnpm dev
```

Open <http://127.0.0.1:3100/ingresar> and sign in with `propietaria@demo-volcan.test` and `Demo-Posada-2026`. The demo command resets the selected local database and builds a fictional hotel day. See the [installation guide](docs/INSTALL.md) for other logins, slots, tests and hosted setup.

## Screenshots

Local captures from the fictional Hotel Demo Volcán. The interface has evolved since these captures.

| Front desk | Calendar |
| --- | --- |
| ![Today board with fictional arrivals](docs/screenshots/01-hoy.png) | ![Calendar with fictional reservations](docs/screenshots/03-calendario.png) |
| **Housekeeping** | **Reservation** |
| ![Room cleaning status](docs/screenshots/02-limpieza.png) | ![Fictional reservation details](docs/screenshots/04-reserva.png) |
| **Suggested guest reply** | **Assistant question** |
| ![Draft reply to a fictional guest message](docs/screenshots/05-asistente.png) | ![Assistant answer about fictional arrivals](docs/screenshots/06-preguntas.png) |

## Documentation

- [Install and run the demo](docs/INSTALL.md)
- [Architecture and domain rules](docs/ARCHITECTURE.md)
- [Deployment, backups and recovery](docs/DEPLOY.md)
- [Integration modes and requirements](docs/INTEGRATIONS.md)
- [Roadmap](docs/ROADMAP.md)
- [v1.0.0 release notes and verification](docs/RELEASE-v1.0.0.md)
- [Final class project report](docs/PROJECT-REPORT.md)
- [Contributing](CONTRIBUTING.md), [security reporting](SECURITY.md) and [code of conduct](CODE_OF_CONDUCT.md)

Released under the [MIT License](LICENSE). Hosting and external services have their own costs and terms.
