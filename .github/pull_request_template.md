## What and why

<!-- What does this change do, and which problem does it solve? Link the issue: Closes #… -->

## How it was tested

<!-- Commands run, scenarios checked in the portal or on the verification page. -->

## Checklist

- [ ] `pnpm check` passes (format, lint, type-check, tests, contract tests)
- [ ] Tests cover the new behaviour (API integration test, core unit test or Foundry test)
- [ ] Ledger or signing changes keep old records verifiable (hash and signature formats are versioned)
- [ ] No personal data, secrets or lot attributes newly exposed on public endpoints
- [ ] Documentation updated (README, `docs/`, `.env.example`, CHANGELOG)
