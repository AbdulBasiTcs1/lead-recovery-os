# Contributing

Lead Recovery OS is public source for portfolio and demo review. All rights are reserved by Abdul Basit. Contributions are accepted only when Abdul Basit explicitly agrees to them.

## Before changing code

1. Read `README.md` and `DESIGN.md`.
2. Keep the locked Apple Editorial design intact unless Abdul Basit approves a design change.
3. Keep demo data clearly labelled. Never add invented customer results.
4. Never commit secrets, `.env` files, tokens or private customer data.

## Quality gate

Every change must pass:

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

## Pull requests

- Keep changes small and focused.
- Explain the problem, the change and the test evidence.
- Include desktop and phone screenshots for UI changes in light and dark themes.
- Do not weaken validation, auth checks, idempotency or tenant isolation.
