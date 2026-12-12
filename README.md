# SliceDrop

[![MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT) · [Open SliceDrop](https://slicedrop.quiet-ledger-27a12e8884b5.workers.dev) · [Watch the demo](https://youtu.be/ZH6-eFbRjFk)

What would a $10 slice of Nvidia look like as a birthday card? Pick an asset, wrap a message and send a link. The recipient can compare the original quote with today's price. **This is a gift preview. No money or shares change hands.**

## Try one gift

1. Choose Nvidia and $10. Open **Receipt** to compare the CoinGecko reference with the cost of buying that amount on Solana.
2. Switch to KRW, EUR or JPY to see the display value. **Try Demo Wallet** uses sample balances. Changing the display currency leaves the dollar amount intact.
3. Add a short note, click **Wrap a gift preview** and open the unwrap page. Download the 1200×630 card or copy the link. Anyone with the link can read the note, so use a fictional name.

[Open an existing card](https://slicedrop.quiet-ledger-27a12e8884b5.workers.dev/g/sd_877hg5bp) · [Read its Action metadata](https://slicedrop.quiet-ledger-27a12e8884b5.workers.dev/api/actions/gift/sd_877hg5bp) · [Preview in a Blink client](https://dial.to/?action=solana-action%3Ahttps%3A%2F%2Fslicedrop.quiet-ledger-27a12e8884b5.workers.dev%2Fapi%2Factions%2Fgift%2Fsd_877hg5bp)

Hosted cards have a 30-day storage limit. If a link expires, make a new card from the studio.

## How CoinGecko API is used

The [market client](src/clients/coingecko.mjs) looks up the asset, its reference price, currency rates and price history. Public CoinGecko and GeckoTerminal feeds support the keyless preview. Certain RWA and wallet endpoints require an eligible server configuration.

The [price check](public/fair-price.js) calculates `(quote / reference − 1) × 100`. A $101.50 quote against a $100 reference reaches the 1.50% warning. A discount begins at −0.50% and an elevated price at +0.75%. The weekend example adds an illustrative 2.45%. An unavailable comparison is identified in the receipt. Use **Refresh prices** when a feed is busy.

## How Solana is used

Each card points to a Solana mint. Jupiter quotes the chosen amount. The receipt separates a quote, a simulated swap and a confirmed Devnet memo. Local WebCrypto signs with a temporary Ed25519 key. This signature proves the message was signed locally and gives no proof of funding. A hosted signer can optionally broadcast a memo. The Solana Action returns a transaction for a wallet to review.

## Run locally

Use Node.js 24 and a network connection. No installation, wallet or API key is required. The local server keeps cards in memory. Keep it running while you open the link.

```sh
npm test
npm start
```

Open [the studio](http://127.0.0.1:3851). The tests include live public endpoints. See [.env.example](.env.example) for optional Worker bindings. Leave credentials unset for local use.

## Built from 1 December

The gift composer, amount-specific price check, wallet comparison, share card and recipient receipt form one flow. [Architecture](docs/architecture.svg) · [Verification checklist](SUBMISSION-CHECKLIST.md)

## Screenshots

Local preview, 12 December 2026. Prices and availability change. The linked video shows an earlier build.

![Nvidia gift preview and quote spread](docs/screenshots/01-main-foil-shield.png)

![Demo wallet payment comparison in USD](docs/screenshots/02-smart-spend-fx.png)

![Sealed card before opening](docs/screenshots/03-wrapped-blink-png.png)

![Recipient view and price receipt](docs/screenshots/04-unwrap-receipt.png)

[Data powered by CoinGecko](https://www.coingecko.com/en/api)
