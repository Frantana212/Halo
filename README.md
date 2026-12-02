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

## What the server does
| Endpoint | Purpose |
|---|---|
| `GET /api/status` | Tells the page whether live fares are on (test or live mode) |
| `GET /api/places?q=` | Airport and city autocomplete from Duffel |
| `POST /api/search` | Creates a Duffel offer request and returns offers |
| `POST /api/flex` | Same search at ±1–3 days, cheapest per day (up to 6 extra searches) |
| `GET /api/offer?id=` | Re-checks the latest price before checkout |
| `POST /api/book` | Creates the order, re-checking the price first |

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
