# Contributing to AuthenTrace

Thanks for helping make supply chains more trustworthy. This guide gets you from a fresh clone to a
merged pull request.

## Ground rules

- Be kind and constructive: see the [Code of Conduct](CODE_OF_CONDUCT.md).
- Report vulnerabilities privately: see [SECURITY.md](SECURITY.md).
- Open an issue before large changes so we can agree on the approach.

## Setup

Requirements: Node.js 22.13+ (see `.nvmrc`), pnpm 10, and [Foundry](https://getfoundry.sh) for the
smart contract. Docker is optional.

```bash
git clone --recurse-submodules https://github.com/sadrulemail/authentrace.git
cd authentrace
pnpm install
pnpm env:init   # .env with random secrets
pnpm dev        # API on :4000, web app on :5173, demo data loaded
```

## Project layout

| Path            | What lives there                                                               |
| --------------- | ------------------------------------------------------------------------------ |
| `packages/core` | Shared domain logic: hashing, signatures, Merkle trees, GS1, EPCIS, risk rules |
| `apps/api`      | Fastify REST API, PostgreSQL/PGlite schema, services, anchoring, demo seed     |
| `apps/web`      | React app: public verification page and partner portal                         |
| `contracts`     | `AuthenticityRegistry` Solidity contract and Foundry tests                     |
| `docs`          | Architecture and API guides                                                    |

## Before you open a pull request

```bash
pnpm check   # Prettier, ESLint, type-check, all tests, contract tests
```

- **Tests**: business rules belong in `packages/core` with unit tests; endpoints get an integration
  test in `apps/api/test`; contract changes get Foundry tests (including fuzz tests where useful).
- **Ledger compatibility**: never change how an existing event is hashed or signed. Introduce a new
  payload version (`v: 2`) or signing domain instead, and keep verifying the old one.
- **Public data**: anything returned by `/v1/public/*` or `/v1/verify` is visible to anyone. Do not
  add commercial or personal data there.
- **Smart contract**: run `pnpm contracts:build` after changing the contract so the API's typed
  artifact (`apps/api/src/chain/registry-artifact.ts`) stays in step.
- **UI text**: consumer-facing strings live in `apps/web/src/lib/i18n.tsx` in English and Bangla.
  Add both.

## Commits and pull requests

- Use [Conventional Commits](https://www.conventionalcommits.org): `feat(api): …`, `fix(web): …`,
  `docs: …`, `test(core): …`.
- Keep pull requests focused; fill in the template, including how you tested.
- Add a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md) for user-visible changes.
