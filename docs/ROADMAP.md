# Roadmap

The immediate goal is a repeatable clean installation and a reliable daily workflow for owners and reception staff. The following work depends on contributor capacity, provider access and evidence from staging.

| Area | Present state | Next milestone |
| --- | --- | --- |
| First-run experience | The v1.0 setup flow creates the first property and owner. | Guide operators through rooms, currency, rates, staff access and a backup rehearsal. Add clearer recovery steps for interrupted setup. |
| Channel managers | Booking.com and Expedia paths have fake-server coverage. A Nestiz connector has been built and exercised separately in test mode using a Channex-style intermediary. | Validate mapping, availability/rates/inventory, reservation delivery, replay and staff recovery in an approved sandbox, then qualify a live property connection. |
| Payments | The hosted checkout and refunds are simulated. | Add a hosted or tokenized checkout adapter for an approved regional processor. Verify settlement, idempotency, refunds and reconciliation. |
| Email and WhatsApp | Local SMTP capture and a fake Graph API exercise the app flows. | Verify production sender domains, WhatsApp Business accounts, signed callbacks, templates, opt-in and delivery recovery. |
| Guest CRM | Guest records, reservations and conversations are available. | Add reviewed duplicate resolution, consent and contact preferences, stay history, and narrowly scoped retention and export tools. |
| Imports and reporting | Reservation exports support preview, application and reconciliation. | Improve coverage indicators and source-change review. Evaluate additional export types with synthetic fixtures and documented mappings. |

Keep all assistant plans suggestion-only. Expand offline evaluations and validate any new model behavior separately under approved data and budget controls. See [integration requirements](INTEGRATIONS.md) and [the project report](PROJECT-REPORT.md).
