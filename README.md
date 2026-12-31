# Halo — flight search with live Duffel fares

The page lives in `public/index.html`. The small server in `api/` and `lib/` talks to Duffel, so your secret key never reaches the browser. There's nothing to install: it needs Node 18 or newer and has no dependencies.

Without a Duffel key, the page falls back to demo fares, so it always works.

## 1. Get a Duffel test key (2 minutes)
1. Sign up at https://app.duffel.com
2. Open **More → Developers → Access tokens** and create a **test** token. It starts with `duffel_test_`.

Test mode is free and uses Duffel's sample airline, "Duffel Airways", so you can search and book end to end without real money.

## 2a. Put it online with Vercel (easiest)
1. Upload this folder to a new GitHub repository. GitHub's web page lets you drag and drop the files.
2. At https://vercel.com, choose **Add New → Project**, import the repository and keep the defaults.
3. Under **Settings → Environment Variables**, add `DUFFEL_ACCESS_TOKEN` with your test token as the value.
4. Click **Deploy**. Open the link and the badge at the top should read **Duffel test mode**.

## 2b. Or run it on your own computer or server
```
cp .env.example .env      # then paste your token into .env
node server.js            # open http://localhost:3000
```
On a VPS, keep it running with `pm2 start server.js` or a systemd service, and put it behind HTTPS (Caddy or nginx).

## Payments with Revolut (recommended)
Customers pay Halo through Revolut's secure pop-up, by card, Apple Pay or Google Pay. Halo then books the seats with Duffel, paid from your Duffel balance. If the airline can't confirm, the customer is refunded in full automatically. Revolut charges 1% + 20p for UK consumer cards on the Basic plan.

Set these in Vercel:
- `REVOLUT_SECRET_KEY`: the Merchant API **secret** key (Secret). Start with a sandbox key.
- `REVOLUT_ENV`: `sandbox` (default) or `prod`.
- `HALO_FEE` and `HALO_FEE_PERCENT` (optional): Halo's fee = fixed + percent of the fare, e.g. `3.99` and `3`. It's **folded into every price** customers see, from the first search result to checkout, with no separate fee line. UK law (DMCC Act 2024) bans hiding mandatory fees or adding them late ("drip pricing"), so the fee must never be charged on top of the price shown.

How it works: `POST /api/pay-start` checks passengers and the latest fare, then creates a Revolut order for fare + fee with **manual capture**, so the money is only held. The page opens the pop-up. `POST /api/pay-complete` confirms with Revolut that this exact order is authorised and books with Duffel. It **captures** the money only once the airline confirms, and **releases the hold** if booking fails, so the customer is never charged for a failed booking. Repeat calls return the same booking and never book twice.

### Closed-page safeguard
If the customer closes the page right after paying, Revolut still tells Halo about the payment (`POST /api/revolut-webhook`, signed with HMAC-SHA256 and checked). Halo then finishes the booking, or releases the hold, exactly as the page would have. The passenger details needed for that are saved at `pay-start`, **encrypted** (AES-256-GCM), in a **private** Vercel Blob store, and deleted automatically after 30 days. A claim in the store makes sure the page and the notification can never both book the same payment.

Needs: a private Blob store connected to the project (`BLOB_READ_WRITE_TOKEN`), `HALO_DATA_KEY` (any long random string), and, while Vercel Authentication is on, a Protection Bypass for Automation (Vercel adds `VERCEL_AUTOMATION_BYPASS_SECRET`). Then open `/api/revolut-webhook?setup=1` once per Revolut environment (sandbox, then live) to register the address. `/api/status` shows `safeguard: true` when it's on. Self-hosting: set `HALO_STORE_DIR` to a folder instead of Blob.

Before going live:
- Run `/api/revolut-webhook?setup=1` again after switching to live Revolut keys.
- Keep your Duffel balance topped up. Every booking is paid from it.
- Pay by Bank can't be tested in Revolut's sandbox, and its refunds aren't automatic. Add it after card payments are proven.

## Card payments (Duffel Cards)
Customers pay by card in Duffel's secure card form, an iframe from Duffel, so card numbers never touch your server. Their bank may ask them to confirm with 3D Secure. The airline then charges the card for the fare.
- The card form is a React component, so `npm run build` bundles it into `public/halo-card.js`. Vercel runs this automatically. On your own server, run `npm install && npm run build` once.
- Test mode: use card `4242 4242 4242 4242`, any future expiry and any CVC. If a bank code is asked for, enter `111-111`. Test cards only work on Duffel Airways flights.
- Live mode: Duffel support must approve card payments for your account first. Then set `ALLOW_LIVE_BOOKINGS=true`.
- Your own fee: Duffel Cards charges the exact airline fare. A separate service fee would need its own charge, for example through Stripe.

## "Just ask" box (Claude)
Visitors can type a trip in plain words, like "somewhere warm in February under £300". Claude turns it into up to 4 concrete searches, and Halo prices each one live with Duffel. The box appears once one of these is set in Vercel:
- `ANTHROPIC_API_KEY` (recommended): a Claude API key from the Claude Console (platform.claude.com/settings/keys), with credits added. Optional: `ANTHROPIC_MODEL`, which defaults to `claude-haiku-5-5`.
- or the same through **Vercel AI Gateway** (billed to Vercel, with a spending cap): `ANTHROPIC_API_KEY` = an AI Gateway key, `ANTHROPIC_BASE_URL=https://ai-gateway.vercel.sh`, `ANTHROPIC_MODEL=anthropic/claude-haiku-5.5`. This is what Halo uses now.
- or `AWS_BEARER_TOKEN_BEDROCK` plus `BEDROCK_REGION` and `BEDROCK_MODEL_ID`, for Claude on Amazon Bedrock.

If both are set, the Anthropic API is used. Each ask costs one small Claude call plus up to 4 Duffel searches.

## What the server does
| Endpoint | Purpose |
|---|---|
| `GET /api/status` | Tells the page whether live fares are on (test or live mode) |
| `GET /api/places?q=` | Airport and city autocomplete from Duffel |
| `POST /api/search` | Creates a Duffel offer request and returns offers |
| `POST /api/flex` | Same search at ±1–3 days, cheapest per day (up to 6 extra searches) |
| `GET /api/offer?id=` | Re-checks the latest price before checkout |
| `POST /api/ask` | Claude plans trips from plain words; Halo prices them live |
| `POST /api/pay-start` | Checks the booking, creates the Revolut order (fare + fee) |
| `POST /api/pay-complete` | Verifies the Revolut payment, books with Duffel, refunds if it fails |
| `POST /api/card-key` | Short-lived key for the card form and the 3D Secure check |
| `POST /api/book` | Creates the order, paid by card (or from the balance in test mode) |

## Before taking real money (going live)
Live bookings are **switched off by default**, even with a live key. `api/book.js` pays Duffel from your Duffel balance, so you must charge the customer first. To go live:
1. Finish Duffel's live-account setup in their dashboard and add funds or set up Duffel Payments.
2. Add a payment step that charges the customer before `/api/book` runs. Duffel Payments and Stripe both work. This is the one piece still to build.
3. Swap in your live token and set `ALLOW_LIVE_BOOKINGS=true`.
4. Check UK rules for selling flights (ATOL, consumer law) with the CAA or a lawyer.

## Costs to know
Duffel charges per confirmed booking, not per search, but there's a fee if you make more than 1,500 searches per booking. The "Check nearby dates" button runs 6 searches and Refresh prices up to 5, so both run only when the user taps them.

## Still estimated, even with the server
- **Explore by budget** uses estimates. Tapping a city runs a real search.
- **Price alerts** are stored in the user's browser and refresh when the user taps Refresh. Email alerts would need a database, a scheduled job and an email service.
- **Extras** (bags and seats) are demo-only for now. Live bookings use the fare as sold.
