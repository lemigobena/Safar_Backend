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

Add both values to your local `.env` (see `.env.example`) or export them in the environment before starting the server or running `docker compose`. Test runs via `npm test` automatically generate random values per run via `tests/setup-env.mjs` when these variables are unset.
