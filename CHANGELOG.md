# Changelog

## 1.1.0

- Added a bilingual, owner-controlled direct booking page with live quotes, transactional availability checks and a reception confirmation queue.
- Added a signed, bounded online worker tick and a Supabase Cron/Vault scheduler. Bundled the public Supabase root CA for verified runtime database connections.
- Added Gmail SMTP support, sender checks, a per-property send limit and an owner email test with queue and delivery status.
- Added switch-day matching for imported stays and incoming channel reservations, with an owner review queue for uncertain matches and cancellations.
- Added the Aiosell shared-sandbox adapter and extended Nestiz test-mode support with conflict handling and occupancy mirror preparation.
- Improved narrow folio layouts and browser journey handling around page startup.
- Updated the public installation, deployment, class project and release documentation.

## 1.0.0

Initial public edition with the Spanish front desk, inventory and rates, operations, folios, reports, Cloudbeds export import, simulated integrations, suggestion-only assistant and first-run installation. [Release notes and verification](docs/RELEASE-v1.0.0.md)
