# Persistence and tenant isolation

## Honest status

The Prisma schema and the initial Postgres migration are ready in
`prisma/`. The Prisma client is not wired into the running app yet,
because no database has been provisioned and no `DATABASE_URL` exists.
The demo still uses the in memory repository, and webhook leads reset
when the server restarts. Nothing in this document should be read as
"database persistence is live".

## What already holds today

- Every lead carries `agencyId` and `clientId`. The agency id is
  resolved on the server, never from the webhook payload. The strict
  payload schema rejects an `agencyId` field, so a caller cannot spoof
  a tenant. A test covers this.
- The repository interface is tenant scoped on every method.
  Idempotency keys are unique per agency, lists are filtered by
  agency, and reading or updating another agency's lead returns null,
  the same as a lead that does not exist.
- Roles are checked through one permission table. A `client_viewer`
  only sees leads for their own client locations.
- The escalation sweep runs per agency, is idempotent, skips terminal
  leads, and records notification intents in an outbox with stable
  dedupe keys. Intents stay `queued` until a real provider confirms
  sending, so proof reports never claim a message was delivered when
  it was not.

## Database level isolation in the schema

- Every tenant owned table carries `agencyId`.
- Child rows use composite foreign keys: a lead references
  `(agencyId, clientId)` on `client_locations`, and audit events,
  notifications and idempotency keys reference `(agencyId, leadId)`
  on `leads`. The database itself rejects a cross agency reference,
  even if application code has a bug.
- Unique constraints are tenant scoped: `(agencyId, key)` for
  idempotency and `(agencyId, dedupeKey)` for notifications.
- Indexes lead with `agencyId`, including the sweep query shape
  `(agencyId, status, deadlineAt)`.

## Wiring steps when a database exists

1. Provision Postgres and set `DATABASE_URL` in the environment, never
   in git.
2. Install `prisma` and `@prisma/client`, run `prisma migrate deploy`
   and `prisma generate`. Add the generate step to CI.
3. Implement `PrismaLeadRepository` behind the existing
   `LeadRepository` interface, keeping every method tenant scoped.
   Map database timestamps to epoch milliseconds at the boundary.
4. Create the client location row inside the same transaction as the
   first lead for that client, or resolve clients from a setup screen
   before accepting webhooks for them.
5. Run the existing tenancy and escalation tests against the Prisma
   repository with a disposable test database before switching the
   webhook route over.
6. Add auth so the tenant context comes from a session. Until then the
   webhook agency comes from `LEAD_RECOVERY_AGENCY_ID` server
   configuration and defaults to the labelled demo agency.

## Known limits

- No auth or sessions yet, so there is no real user identity behind
  the tenant context in the demo.
- The client id is currently derived from the client name for demo
  and webhook leads. Real client records replace that derivation.
- The notification outbox has no provider yet. Email is the first
  planned channel, with opt out handling before any customer sending.
