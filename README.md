# Paid clients

A private, single-page CRM for paying clients: company, contract type, amount, start and end dates, the next and last scheduled payment, and an email reminder 30 days before the last scheduled payment. You can also send a reminder to any email address by hand, and add or update a client from a typed or dictated note, which Claude turns into a pre-filled form you check before saving.

Runs on Cloudflare (Worker, D1 database, daily cron, Access login). Code lives on GitHub; every push to `main` deploys.

## How the dates work

- Payments are taken in advance on the start date, then every 1, 3 or 12 months on the same day of the month (clamped to month end, e.g. 31 Jan → 28 Feb → 31 Mar).
- The **end date** is when the contract stops. A payment that would fall on or after it is not scheduled. So annual from 2027-01-01 to 2029-01-01 pays on 2027-01-01 and 2028-01-01, and the last payment is 2028-01-01.
- No end date means a **rolling** contract: it has no last payment, so no automatic reminder.
- A **one-off** contract has one payment, on the start date.
- Every day at 07:00 UTC the Worker emails a reminder for each client whose last payment is 0–30 days away and hasn't been reminded for that date yet. It goes to the client's "renewal reminder" addresses, or to `OWNER_EMAIL` when that field is empty. Extending the end date gives a new last payment, so the next reminder fires again. A failed send is logged and retried the next day. Missed days are caught up while the last payment is still ahead.

## One-time setup

1. **Cloudflare** (free plan is enough):
   ```sh
   npx wrangler login
   npx wrangler d1 create paid-clients
   ```
   Put the printed `database_id` into `wrangler.toml`.
2. **Domain and login:** add a custom domain to the Worker (Workers → paid-clients → Settings → Domains), for example `clients.yourdomain.com`. In Zero Trust → Access → Applications, add a *self-hosted* application for that hostname with a policy that allows only your email. Copy the application's **AUD tag** into `ACCESS_AUD` and your team domain (`<team>.cloudflareaccess.com`) into `ACCESS_TEAM_DOMAIN` in `wrangler.toml`. The API refuses every request without a valid Access token, and `workers_dev = false` keeps the unprotected `*.workers.dev` address off.
3. **Email:** create a Resend account, verify your sending domain (SPF/DKIM), then set `MAIL_FROM` and `OWNER_EMAIL` in `wrangler.toml` and:
   ```sh
   npx wrangler secret put RESEND_API_KEY
   ```
4. **Reading notes (optional):** `npx wrangler secret put ANTHROPIC_API_KEY`. Without it the "Fill the form" button is disabled and you add clients by hand.
5. **Other settings** in `wrangler.toml`: `REMINDER_DAYS` (30), `DEFAULT_CURRENCY`, `TIMEZONE` (decides what "today" is).
6. **GitHub:** add repository secrets `CLOUDFLARE_API_TOKEN` (template "Edit Cloudflare Workers", plus D1 edit) and `CLOUDFLARE_ACCOUNT_ID`. Pushing to `main` then runs type-check and tests, applies migrations and deploys.

## Local development

```sh
npm install
printf 'DEV_AUTH_BYPASS=1\nEMAIL_DRY_RUN=1\n' > .dev.vars
npm run db:migrate:local
npm run dev
```

Open http://localhost:8787. `DEV_AUTH_BYPASS` only works on `localhost`/`127.0.0.1`. `EMAIL_DRY_RUN=1` logs emails instead of sending them. Trigger the daily job with `curl "http://localhost:8787/__scheduled?cron=0+7+*+*+*"`.

```sh
npm run typecheck
npm test
```
