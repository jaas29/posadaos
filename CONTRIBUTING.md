# Contributing to PosadaOS

Use [the installation guide](docs/INSTALL.md) to set up a disposable local slot. Read [the architecture](docs/ARCHITECTURE.md) before changing shared contracts, database functions or access rules. Keep user-facing labels, validation and outcomes in Spanish.

1. Open an issue or discuss the proposed behavior with maintainers when a change affects cross-module contracts, migrations or deployment. Include the user workflow and expected outcome.
2. Create a focused branch. Use existing module interfaces and add or update regression coverage when behavior changes. Use a separate slot if you work in a second checkout.
3. Run `pnpm check`. For database changes, run `pnpm db:lint` and `pnpm test:integration`. For schema changes, regenerate types with `pnpm db:types` and inspect the diff. For key UI workflows, run `pnpm test:e2e`. For assistant changes, run `pnpm eval:assistant`.
4. In the pull request, describe the change, migration or configuration needs, commands and results, and any checks still pending. Identify whether provider evidence came from fixtures, a sandbox or a live account.

Use fictional data in code, tests, screenshots, issues and logs. Keep exports, backups, credentials and real provider payloads in private storage. Test providers with isolated accounts or loopback fakes. Get the installation operator's approval for activities that incur charges or send real messages, publish inventory or move money.

See [security reporting](SECURITY.md) for vulnerabilities and the [code of conduct](CODE_OF_CONDUCT.md) for community expectations. Contributions are released under the [MIT License](LICENSE).
