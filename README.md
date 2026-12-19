# Lead Recovery OS

[![CI](https://github.com/AbdulBasiTcs1/lead-recovery-os/actions/workflows/ci.yml/badge.svg)](https://github.com/AbdulBasiTcs1/lead-recovery-os/actions/workflows/ci.yml)
[![CodeQL](https://github.com/AbdulBasiTcs1/lead-recovery-os/actions/workflows/codeql.yml/badge.svg)](https://github.com/AbdulBasiTcs1/lead-recovery-os/actions/workflows/codeql.yml)

Lead Recovery OS helps agencies make sure every client lead gets a fast, useful response and a clear next step.

Agencies generate leads for local service clients, then lose bookings and renewals when client teams reply late, miss enquiries, or fail to follow up. This system captures the lead, starts a response timer, alerts the owner, escalates when the deadline passes, sends a human approved recovery message, moves the lead toward booking, and proves what happened.

![Apple Editorial White locked design](docs/design/apple-editorial-white.webp)

## Current status

First verified MVP slice. This is a working demo command center and webhook intake, not a production multi tenant SaaS yet.

Working now:

- Apple Editorial White command center with Apple Editorial Black dark mode.
- Theme toggle persisted in localStorage, first visit follows system preference.
- Interactive recovery queue with All, At Risk, Breached and Replied filters.
- Lead inspector with owner, deadline countdown, escalation target and draft reply.
- Inspector draft panel wired to the draft boundary: template draft from approved facts only, approve exact text, reject, edit resets approval, and sending stays disabled until the exact text is approved. Mark replied, mark booked and mark lost actions.
- Demo simulator: new lead, advance time, escalation, recovery message, booking and reset.
- Typed domain rules for SLA status, escalation, sequence stop rules and recovery metrics.
- Validated webhook intake at `POST /api/webhooks/leads`.
- Optional API key check, idempotency handling and structured errors.
- Agency workspace sections: client locations, recovery rules, message templates, proof report by client, integrations status and team roles with permission checks.
- Per lead audit timeline in the inspector, derived from recorded lead timestamps.
- Lead status transition guards: booked, lost and opted out leads cannot move backwards.
- Security headers on every route and an enforced 64 KB webhook body limit.
- Tenant scoped leads and repository: agency id resolved on the server, payload cannot spoof a tenant, idempotency keys unique per agency, client viewers limited to their own client locations.
- Idempotent escalation sweep with a notification outbox. Intents stay queued until a real provider confirms sending. Signed in operators can run the same sweep on demand from the Agency Leads section through `POST /api/jobs/escalation-sweep`, which requires the `jobs:run` permission, resolves tenant scope from the session only, rejects any request fields, is rate limited per agency user, and reports scanned, alerted and escalated counts plus the queued alerts. `GET /api/jobs/escalation-sweep` lists queued alerts for the session agency without running a sweep. The same sweep also runs automatically on an interval inside the server process (started from `src/instrumentation.ts`, every 60 seconds by default, configured with `LEAD_RECOVERY_SWEEP_INTERVAL_SECONDS`, `off` disables it, an invalid value disables it and is reported instead of guessed). The runner visits every agency with stored leads, skips a pass that overlaps one still running, and records each agency's last run separately. `GET /api/jobs/sweep-schedule` requires `jobs:run` and returns the schedule plus only the session agency's last automatic run, which the Agency Leads timer panel shows honestly. Because it lives in the web server process, the timer stops when the server stops; a multi instance deployment should move it to a queue or cron worker. Queued alerts are never shown as sent.
- Prisma schema and initial Postgres migration with composite tenant foreign keys. Not wired to a live database yet, see `docs/persistence.md`.
- Draft boundary: templates render only from approved client facts (missing facts fail closed), AI provider drafts and template drafts both require human approval of the exact text before sending, edits reset approval, and opted out or closed leads cannot be drafted. Email dispatch queues approved drafts only; no email provider is connected yet, so nothing claims to be sent.
- Signed session foundation: HMAC SHA256 session tokens with expiry, tamper detection, HttpOnly cookie helpers and role permission guards. `GET /api/leads` requires a valid session with `leads:read` and returns only the session agency leads. It fails closed with 503 until `SESSION_SECRET` (32+ characters) is configured. `POST /api/auth/login` issues a session after scrypt password verification against operator configured users (`LEAD_RECOVERY_USERS_JSON`, hashes from `npm run hash-password`), with generic credential failures and per address plus email rate limiting. `POST /api/auth/logout` clears the cookie and `GET /api/auth/me` returns the session identity. The `/login` screen signs in against those routes in the locked design, shows the signed in role and agency, and signs out. POST /api/auth/signup creates a new agency workspace and its first agency admin (server generated agency id, scrypt hashed password, 12 character minimum, rate limited, spoofed tenant or role fields rejected), issues a session, and that user can sign in through the same login route. There is no email verification, password reset or identity provider yet, and registered users reset on server restart like the rest of the live data. The command center Agency Leads section reads `GET /api/leads` when signed in and shows honest signed out, not configured, forbidden, empty and error states. It never falls back to demo data. Operators can mark a live lead replied, booked or lost from that section through `PATCH /api/leads/:id`, which requires the `leads:write` permission, resolves tenant scope from the session only, returns a generic 404 for another agency lead, rejects moves out of a terminal status with 409, treats repeating the current status as a safe no-op, and is rate limited per agency user. Signed in operators can also add a lead manually from the Agency Leads section through `POST /api/leads`, which requires `leads:write`, fixes the source to manual entry on the server, rejects spoofed tenant, status and demo fields, starts the response timer on save, and honours an `Idempotency-Key` header so a retried submit returns the same lead instead of a duplicate.
- Live proof report in the Agency Leads section, counted only from the signed in agency leads the server returned: waiting, breached now, missed deadline, replied, booked, escalated and lost counts, median first response, answered within target and booked shares with honest no data states, and a per client table. There is no date range filter yet, so it covers every lead currently stored, and demo sample data never enters it.
- Client locations for the signed in agency: `GET /api/clients` requires `clients:read` and `POST /api/clients` requires `clients:write`, so client viewers can do neither. Tenant scope comes from the session only, spoofed tenant and id fields are rejected, names are unique per agency with a 409 on duplicates, and creation is rate limited per agency user. The Agency Leads section lists saved clients with live lead counts, adds new ones with default owner, escalation target and response target, and picking a saved client in the manual lead form fills those defaults in.
- Lead sources per client: `GET /api/lead-sources` requires `integrations:read` and `POST /api/lead-sources` plus `DELETE /api/lead-sources/:id` require `integrations:write`, which only agency admins hold because creation returns a live webhook credential. Each source binds one saved client location to one channel with its own API key, shown once at creation with only its SHA-256 hash stored. Webhook intake resolves an `lrk_` key by hash to the owning agency, client, owner, escalation target and response target on the server, so the payload only needs the lead name and enquiry. Payload routing that conflicts with the source is rejected with 400, unknown or revoked keys get a generic 401, revoking is idempotent, and each source has its own rate limit bucket. The Agency Leads section lists sources with key prefix, status and last lead time, shows a new key once with a copy button, and revokes keys. Routing defaults are a snapshot from the client at creation, so revoke and recreate a source to change them.
- Message templates for the signed in agency: `GET /api/templates` requires `templates:read` (agency admin and operator) and `POST /api/templates` plus `DELETE /api/templates/:id` require `templates:write`, which only agency admins hold because template wording is what customers receive. A template may only use the approved facts `{{lead_name}}`, `{{client_name}}`, `{{option_one}}`, `{{option_two}}` and `{{callback_window}}`, must include the lead and client names, and unknown placeholders are rejected with 400 so wording cannot invent a price or a time. Human approval of the exact rendered text is fixed on the server and cannot be switched off from the payload, names are unique per agency with a 409 on duplicates, another agency template deletes as a generic 404, and changes are rate limited per agency user. The Agency Leads section lists templates with their facts, shows a clearly labelled sample preview while writing, and adds or deletes templates. Templates are stored in memory today and reset on server restart, like the rest of the live data.
- Recovery rules for the signed in agency: `GET /api/rules` requires `rules:read` (agency admin and operator) and `POST /api/rules` plus `DELETE /api/rules/:id` require `rules:write`, which only agency admins hold because a rule sets the response standard and who receives the escalation. A rule names the response target in minutes, an early alert that must land before the deadline, the escalation target, the maximum recovery attempts (1 to 10) and optional quiet hours as a complete 24 hour start and end pair. Names are unique per agency with a 409 on duplicates, another agency rule deletes as a generic 404, spoofed tenant fields are rejected, and changes are rate limited per agency user. The Agency Leads section lists rules and adds or deletes them. One rule can be marked as the default for new leads: creating a new default demotes the previous one in the same agency only. New manual and webhook leads snapshot the default rule response target, alert window, escalation target and attempt cap at intake, and the rule wins over payload or lead source target and escalation values. The lead card shows the rule name it arrived under, and later rule changes never rewrite existing leads. The escalation sweep alerts the owner inside the snapshot alert window, and an alert window of 0 means no early alert. Without a default rule, intake values stand with a 3 minute early alert window. Rules are stored in memory today and reset on server restart, like the rest of the live data.
- Live audit log for the signed in agency: `GET /api/audit` requires `audit:read` (agency admin and operator, client viewer 403, no session 401, no secret 503), returns only the session agency events newest first, capped at 100 by default with an optional `limit` from 1 to 200 and any other query parameter rejected with 400. Events are recorded after manual lead creation, webhook lead creation, lead status changes, sweep owner alerts queued and lead escalations, client creation, lead source creation and key revocation, template creation and deletion, and recovery rule creation and deletion. The actor is the session user id and role, or webhook or system sweep. Key material is never recorded, only the short key prefix. Recording never breaks the primary action. The Agency Leads section shows an Audit log panel with a refresh button. Events are append only in memory today and reset on server restart, like the rest of the live data. The Prisma schema carries an `AgencyAuditEvent` model and migration for the same shape, not wired to a live database yet.
- Team management for the signed in agency: `GET /api/team` requires `team:read` (agency admin and operator) and lists only the session agency members and pending invites, with operator configured users shown read only. `POST /api/team` requires `team:write` (agency admin only) and creates a one time invite for an email and role. No email provider is connected yet, so the invite is a link the admin shares themselves: the token is shown once, only its SHA-256 hash is stored, it expires in 7 days, and one pending invite per email is enforced. A client viewer invite must name saved client locations in the agency. `DELETE /api/team/invites/:id` revokes an invite, `PATCH /api/team/members/:id` changes a member role and client scope, and `DELETE /api/team/members/:id` removes a member. Admins cannot change or remove themselves, the last agency admin cannot be demoted or removed, another agency member is a generic 404, and changes are rate limited per agency user. Removing a member or changing their role revokes their existing sessions at once instead of waiting for token expiry. `POST /api/auth/accept-invite` joins the invite agency with the invite role after setting a password of at least 12 characters and issues a session; unknown, expired, revoked and used links return the same generic error. The Agency Leads section has a Team panel, and the invite link opens an `/invite` page with the token in the link fragment so it stays out of server logs. Team records and invites are stored in memory today and reset on server restart, like the rest of the live data.
- Unit and integration tests for domain rules, workspace summaries, audit timeline, webhook intake, tenant isolation, the escalation sweep, the draft approval boundary, session auth, login, the inspector draft approval panel, the authenticated leads view, lead status actions, manual lead creation, the operator escalation sweep, the live proof report, client locations, lead sources, the automatic sweep interval runner, message templates, recovery rules, default rule intake snapshots, the live audit log, workspace signup, team invites, role changes, session revocation and the deployment health report.
- Deployment health check at `GET /api/health`: no session needed, booleans and fixed labels only, never a secret value, user or customer data. `status` is `degraded` when configuration is missing or invalid and protected routes fail closed, and `readyForRealCustomerData` stays `false` while live data is in memory and no email or AI provider is connected. The honest pre deployment checklist is in `docs/deployment.md`.
- CI for lint, typecheck, tests and production build.

Demo data is clearly labelled. Metrics in the demo are sample data, not customer results.

## Screenshots

### Desktop light

![Desktop light](docs/screenshots/desktop-1440-light.png)

### Desktop dark

![Desktop dark](docs/screenshots/desktop-1440-dark.png)

### Phone light

![Phone light](docs/screenshots/phone-390-light.png)

### Phone dark

![Phone dark](docs/screenshots/phone-390-dark.png)

## Run locally

Requirements: Node.js 22 or newer and npm.

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

## Quality gate

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

All four commands must pass before pushing to `main`.

## Webhook intake

Endpoint:

```http
POST /api/webhooks/leads
Content-Type: application/json
Idempotency-Key: unique-key-from-source-system
x-api-key: required only when DEMO_WEBHOOK_API_KEY is configured
```

Example payload:

```json
{
  "clientName": "Bright Dental",
  "leadName": "Emma W.",
  "enquiry": "Teeth whitening",
  "source": "website_form",
  "owner": "Sara Khan",
  "escalationTarget": "Practice Manager",
  "slaMinutes": 5
}
```

Responses:

- `201` when a new lead is created.
- `200` with `duplicate: true` when the idempotency key was already processed.
- `400` with structured validation details for invalid payloads.
- `401` when an API key is configured and the request key is missing or wrong.
- `413` when the request body is too large.
- `429` when the demo webhook rate limit is exceeded.

With a per client lead source key from the Agency Leads section, the
same endpoint needs only the lead itself. Routing comes from the key:

```http
POST /api/webhooks/leads
Content-Type: application/json
Idempotency-Key: unique-key-from-source-system
x-api-key: lrk_<key shown once at creation>
```

```json
{
  "leadName": "Emma W.",
  "enquiry": "Teeth whitening"
}
```

A payload field that conflicts with the source client, owner,
escalation target, response target or source type returns `400` with
code `source_routing_mismatch`. An unknown or revoked source key
returns the same generic `401` as a wrong demo key.

Copy `.env.example` to `.env.local` for local configuration. Never commit real keys.

## Architecture

```text
src/
  app/
    page.tsx                         Command center route
    login/page.tsx                   Sign in screen
    api/webhooks/leads/route.ts      Webhook HTTP boundary
    api/leads/route.ts               Authenticated lead list
    api/leads/[id]/route.ts          Authenticated lead status action
    api/clients/route.ts             Authenticated client locations
    api/lead-sources/route.ts        Per client lead sources and keys
    api/lead-sources/[id]/route.ts   Revoke a lead source key
    api/templates/route.ts           Authenticated message templates
    api/templates/[id]/route.ts      Delete a message template
    api/rules/route.ts               Authenticated recovery rules
    api/rules/[id]/route.ts          Delete a recovery rule
    api/audit/route.ts               Live audit log for the session agency
    api/team/route.ts                Team list and one time invites
    api/team/invites/[id]/route.ts   Revoke a team invite
    api/team/members/[id]/route.ts  Change role, remove a member
    api/auth/login|logout|me|signup Login, logout, identity and signup routes
    api/auth/accept-invite/route.ts  Join an agency through an invite link
    api/health/route.ts              Deployment health and readiness check
  components/
    CommandCenter.tsx                Interactive demo command center
    LoginForm.tsx                    Sign in, create workspace, session check, sign out
    WorkspaceSections.tsx            Clients, rules, templates, proof, integrations, team
    TemplatesPanel.tsx               Agency templates with sample preview
    RulesPanel.tsx                   Agency recovery rules
    AuditPanel.tsx                   Live audit log panel
    TeamPanel.tsx                    Team members, invites, roles
    InviteAcceptForm.tsx             Accept a one time team invite
    ThemeToggle.tsx                  Light and dark theme toggle
  domain/
    types.ts                         Lead and metric types
    tenancy.ts                       Tenant context, access and permission checks
    login-form.ts                    Login validation, error copy, session parsing
    signup-form.ts                   Create workspace validation and error copy
    recovery.ts                      SLA, escalation, stop and metric rules
    seed.ts                          Clearly labelled demo data
    audit.ts                         Per lead audit timeline
    workspace.ts                     Client summaries, roles, rules, templates
    proof-report.ts                  Live proof counts from agency leads
    clients.ts                       Client location types, parsing, form rules
    lead-sources.ts                  Lead source types, parsing, form rules
    templates.ts                     Template approved facts, parsing, form rules
    recovery-rules.ts                Recovery rule types, parsing, form rules
    audit-log.ts                     Agency audit event types, labels, parsing
    team.ts                          Team types, invite form, parsing
  server/
    lead-repository.ts               Tenant scoped repository interface and demo store
    escalation-job.ts                Idempotent alert and escalation sweep
    sweep-api.ts                     Operator sweep trigger, queued alerts, schedule status
    sweep-scheduler.ts               Automatic interval sweep runner
    notifications.ts                 Notification outbox boundary
    health.ts                        Health report, booleans only, no secrets
    webhook-service.ts               Validation, auth and idempotency logic
    rate-limit.ts                    Demo webhook rate limiter
    session.ts                       Signed sessions, cookie helpers, role guard
    leads-api.ts                     Authenticated tenant scoped lead list and status actions
    clients-api.ts                   Authenticated tenant scoped client locations
    client-repository.ts             Tenant scoped client store
    lead-sources-api.ts              Lead source create, list and revoke
    lead-source-repository.ts        Hashed key store, tenant scoped
    templates-api.ts                 Template list, create and delete
    template-repository.ts           Tenant scoped template store
    rules-api.ts                     Recovery rule list, create and delete
    rule-repository.ts               Tenant scoped recovery rule store
    audit-repository.ts              Append only tenant scoped audit store
    audit-api.ts                     Audit log list with limit validation
    login.ts                         Login, logout and identity boundary
    signup.ts                        Workspace creation boundary
    user-repository.ts               Registered user store, hashed passwords only
    team-api.ts                      Team invites, roles, removal, accept invite
    team-invite-repository.ts        Hashed invite token store, tenant scoped
    session-revocation.ts            Revokes sessions on team changes
    password.ts                      scrypt password hashing and verification
    email-dispatch.ts                Approved draft email queue boundary
tests/
  recovery.test.ts                   Domain rule tests
  webhook.test.ts                    Webhook integration tests
  workspace.test.ts                  Workspace, audit and transition tests
  tenancy.test.ts                    Tenant isolation tests
  escalation-job.test.ts             Escalation sweep tests
  sweep-api.test.ts                  Operator sweep API and panel tests
  sweep-scheduler.test.ts            Automatic interval runner and status tests
prisma/
  schema.prisma                      Postgres schema, not wired to a live database yet
  migrations/                        Initial migration SQL
docs/
  persistence.md                     Persistence status, isolation design, wiring steps
```

The current repository implementation is in memory and resets when the server restarts. That is a deliberate demo persistence boundary for this slice. The repository interface is ready for a Postgres and Prisma implementation.

## Next slices

1. Email verification, password reset and identity provider. Signup creates a workspace and its first agency admin, and admins invite team members with one time links today; email delivery of invites arrives with an email provider.
2. Postgres and Prisma persistence with migrations.
3. A durable background job queue for timers, alerts, escalation and stale lead sequences once persistence exists. The sweep runs on demand and on an in process interval today; that timer stops with the server process.
4. Email provider integration with approved templates and opt out handling.
5. Date ranged and white label proof reports. Client locations, lead sources with per client webhook keys and the live proof report are in the Agency Leads section today.
6. AI reply drafting with human approval and evaluation checks.
7. Deployment, observability, rate limits and production security review.

## Design

The locked design system is documented in [DESIGN.md](DESIGN.md). Apple Editorial White is the light theme. Apple Editorial Black is the dark theme. Same layout, same hierarchy, one blue accent, hairline dividers, no decorative gradient soup.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md). Security reports belong in [SECURITY.md](SECURITY.md).

## License

Public source for portfolio and demo review. All rights reserved. This is not an open source license. See [LICENSE](LICENSE).
