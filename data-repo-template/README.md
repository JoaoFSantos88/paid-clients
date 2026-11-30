# Paid clients data

Private data for the paid-clients page. The page writes `clients.json`, `sent.json` and `settings.json`; the daily `reminders` workflow reads them and writes `auto.json`.

Every day at 07:00 UTC the workflow opens an issue here for each client whose last scheduled payment is within the reminder window, and @mentions the owner, so GitHub sends a notification email. Close the issue when it's handled.

Optional real emails (also to each client's "renewal reminder" addresses): add the repository secret `RESEND_API_KEY` and the repository variable `MAIL_FROM` (e.g. `Billing <billing@yourdomain.com>`, on a domain verified in Resend).
