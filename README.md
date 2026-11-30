# Paid clients

A single-page CRM for paying clients: company, contract type, amount, start and end dates, the next and last scheduled payment, and a renewal reminder before the last scheduled payment (30 days by default). You can send a reminder to any email address through your own mail app, and add or update a client from a typed or dictated note, which Claude turns into a pre-filled form you check before saving.

## How it is hosted

- **This repository** holds only the page's code. GitHub Pages serves it at `https://joaofsantos88.github.io/paid-clients/`. There is no data and no secret in it.
- **`JoaoFSantos88/paid-clients-data`** (private) holds the data as JSON files. The page reads and writes them through the GitHub API, using a fine-grained token that you paste once and that stays in your browser's local storage. Without the token the page shows nothing.
- **The daily reminder** is the `reminders` workflow in the data repository. Its template is in [`data-repo-template/`](data-repo-template). At 07:00 UTC it opens an issue there for each client that is due and @mentions you, so GitHub emails you. With a Resend key it also sends real emails, see the data repo's README.
- **"Fill the form"** calls the Anthropic API from your browser with a key you enter under Settings, also kept only in local storage.

## How the dates work

- Payments are taken in advance on the start date, then every 1, 3 or 12 months on the same day of the month (clamped to month end, e.g. 31 Jan → 28 Feb → 31 Mar).
- The **end date** is when the contract stops. A payment that would fall on or after it is not scheduled. So annual from 2027-01-01 to 2029-01-01 pays on 2027-01-01 and 2028-01-01, and the last payment is 2028-01-01.
- No end date means a **rolling** contract: it has no last payment, so no automatic reminder.
- A **one-off** contract has one payment, on the start date.
- The reminder fires once per last-payment date, on any day from 30 days before it up to the day itself, so a missed day is caught up. Extending the end date gives a new last payment and a new reminder. A failed run marks nothing as sent and tries again the next day.

## Development

```sh
npm install
npm run typecheck
npm test
npm run build
node scripts/remind.ts path/to/data --dry-run --today=2026-11-30
```

A push to `main` runs the type-check and tests, builds `dist/` and deploys it to Pages.

The first version, for Cloudflare Workers with D1 and Access, is on the `cloudflare` branch.
