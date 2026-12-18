# Security Policy

## Supported version

Only the latest commit on `main` is supported during the MVP phase.

## Reporting a vulnerability

Do not open a public issue with exploit details, secrets or private data.

Contact Abdul Basit through the GitHub profile linked from this repository and include:

- Affected route or file.
- Steps to reproduce with demo data only.
- Expected and actual behaviour.
- Impact assessment.

## Security rules for this codebase

- Never commit real API keys, tokens, passwords or customer data.
- Webhook payloads must stay validated and size limited.
- API keys must never be logged.
- Idempotency must be preserved for webhook intake.
- Tenant isolation tests are required before production multi tenant launch.
