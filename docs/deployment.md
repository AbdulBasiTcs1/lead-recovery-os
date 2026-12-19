# Deployment readiness

Lead Recovery OS is not deployed yet, and it is not ready for real
customer data. This page is the honest checklist for the day it is,
so nobody mistakes a running demo for a production system.

## Health check

`GET /api/health` needs no session and returns booleans and fixed
labels only. It never returns a secret value, a user email, a user
count, an agency id or customer data, and it is sent with
`Cache-Control: no-store`.

- `status` is `ok` when the process is up and its configuration is
  usable, and `degraded` when something the operator set is missing
  or invalid: no usable `SESSION_SECRET`, an invalid
  `LEAD_RECOVERY_USERS_JSON`, or an invalid
  `LEAD_RECOVERY_SWEEP_INTERVAL_SECONDS`. Protected routes fail
  closed while degraded.
- `readyForRealCustomerData` is always `false` today. Live data is
  in process memory and resets on restart, and no email or AI
  provider is connected. Point a platform health check at this route
  for liveness, but do not read `status: ok` as production readiness.
- `warnings` repeats those limits in plain words on every response.

## Before any real deployment

1. Wire the Prisma schema to a real Postgres database and replace
   the in memory repositories. See `docs/persistence.md`. Until then
   every restart loses leads, users, invites, keys and audit events.
2. Set `SESSION_SECRET` to at least 32 random characters in the
   platform secret store. Never commit it.
3. Decide how the automatic timer check runs. Today it is an
   interval inside the web server process, so it stops with the
   server and would run once per instance. A multi instance
   deployment needs a queue or cron worker. The sweep is idempotent,
   so overlapping runners cannot double alert or double escalate.
4. Connect an email provider before promising alerts, invites or
   recovery messages by email. Today they queue honestly and the UI
   says they are not sent. Invite links are shared by the admin.
5. Add email verification and password reset, or accept in writing
   that accounts cannot recover a lost password.
6. Serve over HTTPS only. Session cookies get the `Secure` flag on
   HTTPS requests; plain HTTP is for local development.
7. Set `DEMO_WEBHOOK_API_KEY` or use per client lead source keys
   before exposing the webhook endpoint, and keep
   `LEAD_RECOVERY_AGENCY_ID` server side only.
8. Run the full quality gate (`npm run lint`, `npm run typecheck`,
   `npm test`, `npm run build`) and check `GET /api/health` on the
   deployed URL before sharing it.

## Environment variables

See `.env.example` for the full list with notes. Copy it to
`.env.local` for local work and use the platform secret store in
production. Never commit a real value.
