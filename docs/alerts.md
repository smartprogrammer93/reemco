# Price alerts and the weekly deal digest — backend

**Plan:** §5.4 · **Program:** REEA-1769 · **Owner:** Fullstack

Email only for now (WhatsApp comes later). There is no account and no signup
flow beyond the emailed confirmation link: one product + one address is the
whole identity, and nothing else about the shopper is stored.

## Data rules (enforced by the code, not the renderer)

- **A drop is real only when Reemco observed it.** Alerts and the digest read
  `price_history`; a retailer's compare-at strikethrough (`offers.was_price_kwd`)
  is never used. The digest uses the same definition as the deals page
  (`src/lib/catalog/validated-price.ts`), so the email cannot call something a
  deal that the site would not.
- **An alert needs a change, not a claim.** The observation must be the offer's
  current price, in stock, at an enabled Kuwait retailer, and strictly below
  that offer's previous observation.
- **Target-price alerts** fire only at or below the subscriber's target.
- **Nothing is invented.** No price, retailer, title or "was" line is made up.
  An Arabic title is the source's own `title_ar` when the catalog has it;
  otherwise the English title is shown as-is.
- **At-most-once delivery.** `alert_deliveries` has a unique row per
  subscription and price observation (and per subscriber and ISO week for the
  digest), so the sweep's one-hour overlap cannot send the same drop twice. A
  failed send is recorded as failed and not retried; the next real drop
  notifies again.

## Environment (all optional — without them the sweep is skipped and ingest still runs)

| Variable | Purpose |
|---|---|
| `SMTP_URL` | Full SMTP URL (`smtps://user:pass@host:465`). Alternative to the discrete settings below. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | Discrete SMTP settings. |
| `REEMCO_ALERT_FROM` | From header, e.g. `Reemco <alerts@example.com>`. Required to send. |
| `REEMCO_ALERT_TOKEN_SECRET` | ≥16 characters. Signs the confirm/unsubscribe links (HMAC over the subscription id); rotating it invalidates every outstanding link. |
| `REEMCO_SITE_ORIGIN` | Absolute origin for links in emails (already derived from `REEMCO_SITE_ADDRESS` on the box). |

The ingest service reads `/etc/reemco/app.env` (`infra/compose.prod.yml`), so
these live next to the app's other secrets and never in git.

### The box's own relay

No ESP account exists yet, so the production box sends its own mail: `deploy.sh`
installs a postfix null client (direct-to-MX over port 25, no relay account, no
SMTP credential) and fills `REEMCO_ALERT_TOKEN_SECRET` (generated on the box,
never logged, never committed), `REEMCO_ALERT_FROM`,
`SMTP_HOST=host.docker.internal`, `SMTP_PORT=25`, `SMTP_SECURE=false` in
`app.env` **only when they are absent**. `compose.prod.yml` gives the app and the
worker `host.docker.internal` (Docker's `host-gateway`) so they can submit to it.

That is a stopgap, not a mail architecture: there is no SPF/DKIM and no ESP
reputation behind it. When a provider credential lands, replace the `SMTP_*`
lines with `SMTP_URL` (or the provider's discrete settings) and restart the
serving slot; the code and the worker are unchanged.

## Endpoints

| Route | Purpose |
|---|---|
| `POST /api/alerts` | Body `{product, email, kind: "any_drop"\|"target_price", targetPriceKwd?, locale?: "en"\|"ar"}`. Creates or edits the alert and emails the confirmation link. Returns `{ok, status, confirmEmailSent}`. |
| `GET /api/alerts?product=<id-or-slug>&email=<address>` | The state the product page's alert button shows: `none`, `pending`, `confirmed` or `unsubscribed`. |
| `GET /api/alerts/confirm?token=…` | The link from the confirmation email. Idempotent; answers with a small EN/AR page. |
| `GET /api/alerts/unsubscribe?token=…` | The link in every alert and digest. One click stops the email. |

Links are signed, not stored: `v1.<base64url(subscription id)>.<hmac>`, with the
purpose (`confirm`/`unsubscribe`) inside the MAC, so a confirm token cannot
unsubscribe anyone. `503` means the host cannot run alerts yet (no catalog
database, no signing secret, or no SMTP configuration); nothing is stored then.

### Abuse controls (REEA-1897)

`POST /api/alerts` is public and sends mail, so it carries two fixed-window
budgets on the shared KV (Redis on the box), via `src/lib/alerts/rate-limit.ts`:

- **Per caller IP: 5 sign-ups a minute.** The 6th answers `429` with
  `Retry-After` and `X-RateLimit-*`, before any DB or SMTP work.
- **Per address: 5 confirmation emails a day.** Past that the row still updates
  but no further confirmation email is sent (the response says
  `confirmEmailSent: false`), so a distributed burst can only mail one victim
  five times.

An unsubscribe is permanent: a bare re-subscribe edits the row and sends a fresh
confirm link, but leaves `status = 'unsubscribed'` and does not email any price
drop. The person opts back in only by clicking that confirm link (a valid,
unexpired token), which sets `confirmed`. Alert and digest sends already read
`status = 'confirmed'` only, so no alert email is ever sent before double
opt-in.

## Worker

Alerts run in the ingest worker, never on a shopper request: after a tick that
ran ingest jobs, `dispatchPriceAlerts` emails the drops observed since its
watermark (`alert_dispatch_state`, with a one-hour overlap), and
`sendWeeklyDigest` sends this week's digest once per confirmed subscriber.

```
node worker/index.mjs --alerts   # the drop sweep, then exit
node worker/index.mjs --digest   # this week's digest, then exit
```

The digest covers the trailing seven days, lists the biggest validated drop per
product (up to 10), and calls out the subscriber's watched products when they
are among them. A week with no validated drops sends nothing.
