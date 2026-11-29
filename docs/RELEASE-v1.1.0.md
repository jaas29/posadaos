# PosadaOS v1.1.0

This release adds a guest booking page and improves the operator's tools for scheduled jobs, email and channel-manager rehearsals. The [changelog](../CHANGELOG.md) lists the changes since v1.0.0.

## Try the release

Follow the [local installation guide](INSTALL.md) and open **Hoy** at the fictional hotel. For reservations, see [direct booking](DIRECT-BOOKING.md). For provider setup and review queues, see [integrations](INTEGRATIONS.md) and [the online worker runbook](DEPLOY.md#11-online-worker).

## Upgrade from v1.0.0

1. Record the deployed build and migration versions. Create a verified backup and rehearse restoring it into an isolated database.
2. With the release checkout linked to the intended project, review `pnpm exec supabase db push --dry-run` and apply pending migrations without seeds. Deploy the matching web build.
3. Verify sign-in, role restrictions, existing reservations, folio totals and pending jobs. Configure the scheduler and email only when needed. Direct bookings start disabled. Enable them only after reviewing inventory authority, price rules and guest-facing policies.

See [deployment and recovery](DEPLOY.md) for database TLS, scheduling, rotation and backup details.

## Integration status

| Workflow | Scope of this release |
| --- | --- |
| Direct booking | CRC, pay on arrival, owner activation and staff follow-up. The page closes when the property uses Cloudbeds as its authoritative PMS. |
| Online worker | Signed, durable queue processing. Hosted installations must configure and verify their own schedule and quotas. |
| Gmail | Outbound SMTP and owner test send. Gmail inbox replies are handled in Gmail unless a separate inbound relay is provisioned. |
| Channel managers | Nestiz test mode and Aiosell shared sandbox. Test with fictional data. Live OTA connectivity requires provider onboarding and evidence from the actual account. |
| Payments and assistant | Simulated hosted payments. The assistant suggests actions, and staff approve them through ordinary forms. |

The release is available under the [MIT License](../LICENSE).
