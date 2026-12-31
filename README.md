# Safar_Backend

Part of the **Safar** Intercity Transportation Coordination and Departure Management System (Group 15).

## Required Environment Variables

The backend has no built-in default secrets and fails to start in every `NODE_ENV` if either variable is missing, shorter than 32 characters, or set to a previously committed default value.

- `JWT_SECRET` — secret used to sign and verify authentication JWTs (minimum 32 characters).
- `QR_SIGNING_SECRET` — secret used to sign and verify QR payloads (minimum 32 characters).

Generate a unique value for each variable with:

```sh
openssl rand -hex 32
```

Add both values to your local `.env` (see `.env.example`) or export them in the environment before starting the server or running `docker compose`. Test runs via `npm test` automatically generate random values per run via `tests/setup-env.mjs` when these variables are unset. Test files run one at a time because they share a database.

### Optional Environment Variables

- `USSD_GATEWAY_SECRET` — shared secret expected in the `X-USSD-Gateway-Secret` header on the USSD gateway endpoints (`POST /api/ussd`, `POST /api/ussd/session`, `POST /api/ussd/842`). Leave unset or empty to keep those endpoints disabled (`503 USSD_GATEWAY_DISABLED`); when set, it must be at least 32 characters (missing or wrong headers return `401 USSD_GATEWAY_UNAUTHORIZED`). Generate a value with `openssl rand -hex 32`. Signed-in drivers can also use `POST /api/ussd/simulator` with a Bearer token (no `phoneNumber` in the body). Test runs generate a random `USSD_GATEWAY_SECRET` via `tests/setup-env.mjs` when unset.

## Automatic checks

GitHub Actions runs checks on every push, pull request, and manual dispatch. It installs dependencies, type-checks TypeScript, initializes and verifies the PostgreSQL schema, runs all tests, and ensures tracked files are unchanged.

Run the same checks locally with `DATABASE_URL` set to an **empty database made only for tests**. The tests add and delete data, so never use your development database:

```sh
npm ci && npx tsc --noEmit
npx prisma db init --no-advance-ref && npx prisma db verify
npm test && git diff --exit-code
```

## Station and Federal Manager data

Station Managers and Station Operators sign in with accounts from the database (`POST /api/auth/login`), and everything their screens show is stored there. Only the fares a Station Manager edits are still kept in memory: they reset when the server restarts and do not change ticket prices yet.

After pulling a change to `prisma/contract.prisma`, update your local database and add the demo data:

```bash
npx prisma db update
npm run seed:unified
```

Demo sign-ins after seeding:

| Role | Email | Password |
| --- | --- | --- |
| Federal Manager | `solomon.mol@safar.gov.et` | `SafarPass123` |
| Station Manager | `mekdes.sm@safar.gov.et`, `girma.sm@safar.gov.et` | `safar-manager-2026` |
| Station Operator | `abebe.op@safar.gov.et`, `bontu.op@safar.gov.et` | `safar-dispatch-2026` |

A trip counts as a departure when it is marked Departed or Arrived, or when it was approved and its planned time has passed. Station and federal reports share this rule (`src/modules/reports/tripFigures.ts`). Federal reports contain region totals only.
