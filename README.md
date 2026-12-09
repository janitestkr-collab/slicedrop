# SliceDrop

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)

**Gift a $5–$25 real piece of Nvidia, Gold, Tesla, or Apple in 5 seconds — with zero crypto jargon, CoinGecko Fair-Price Shield, Smart Spare Change, and 1-tap Solana Blink unwrap.**

> **Live App:** https://slicedrop.quiet-ledger-27a12e8884b5.workers.dev  
> **YouTube Demo:** https://youtu.be/ZH6-eFbRjFk  
> **Live Unwrap Demo (`/g/:id`):** https://slicedrop.quiet-ledger-27a12e8884b5.workers.dev/g/sd_877hg5bp  
> **Live Solana Blink Action:** https://slicedrop.quiet-ledger-27a12e8884b5.workers.dev/api/actions/gift/sd_877hg5bp  
> **Inspect Blink on dial.to:** https://dial.to/?action=solana-action%3Ahttps%3A%2F%2Fslicedrop.quiet-ledger-27a12e8884b5.workers.dev%2Fapi%2Factions%2Fgift%2Fsd_877hg5bp  
> **Market Data:** [Data powered by CoinGecko](https://www.coingecko.com/en/api)

![Architecture](docs/architecture.svg)

---

## Why SliceDrop?

Sending tokenized stocks or gold to a friend today feels like operating an institutional trading terminal: mint addresses, slippage tolerances, bps spreads, thin pools, and weekend stock-market markups that silently overcharge beginners.

**SliceDrop turns real-world assets on Solana into an Apple Cash × Cash App Gift Card × Wise FX experience** — designed around one Consumer Apps test:

> *"Could someone brand new to crypto wrap, send, and unwrap a real Nvidia or Gold gift card in 5 seconds without asking for help?"*

### Core Consumer Features
1. **5 Luxury Brushed-Metal Foil Gift Cards (`Nvidia`, `Gold`, `Tesla`, `Apple`, `Safe Pick`)**
   - 5 bespoke metallic foil finishes (`emerald-silver`, `champagne-gold`, `crimson-slate`, `titanium-silver`, `prism-iridescent`) with smooth 60fps 15° pointer-reactive foil tilt (automatically honoring `prefers-reduced-motion`).
   - Strict **Zero-Jargon First Screen**: no `Mint`, `Slippage`, `bps`, `TVL`, `AMM`, `ATA`, `SPL`, `Token-2022`, `RPC`, `Lamports`, `CU`, `VersionedTransaction`, or `Solscan` on the visible default studio screen.
2. **CoinGecko Fair-Price Shield + Weekend Markup Protection**
   - Continuously compares live Solana DEX execution quotes against CoinGecko reference prices and translates the spread into a single calm pill (`● Fair Price Now · +0.23%` or `● Weekend Markup · +2.45%`).
   - During closed US stock market hours (or via the interactive **Preview Weekend Markup (+2.45%)** toggle inside `Fair-Price Receipt ⓘ`), SliceDrop flags elevated equity spreads and surfaces a 1-tap **`Switch to Gold (Fair Price) →`** chip.
3. **Smart Spare Change (Investment-Safe Payment Picker)**
   - Connects a Solana wallet (Phantom / Solflare / Backpack) or runs in 1-click **Demo Wallet** mode with live market pricing.
   - Automatically locks stock/gold investments and +25% winning positions (`🔒 Investment — protected`), flags thin-pool hidden costs (`⚠️ High hidden fee`), and recommends the lowest-cost liquid token (`🟢 Best to pay with`).
4. **Wise-Style 4-Currency FX & Shareable 1200×630 Foil PNG + Solana Blink**
   - Instant `USD` · `KRW` · `EUR` · `JPY` toggle with 160ms odometer transitions powered by live FX rates.
   - Wrapping a gift card runs a live 0-cost Solana Mainnet Jupiter `simulateTransaction` check, signs a pure-WebCrypto Ed25519 Solana Devnet Memo receipt, persists the gift in Cloudflare KV, renders a downloadable **1200×630 HTML5 Canvas Holographic Foil PNG**, and generates both a dynamic OpenGraph `/g/:id` unwrap page and a **Solana Actions v2.1.3** chained Blink.

---

## Visual Walkthrough (Live Production Screenshots)

### 1. Main Consumer Gift Studio — Brushed-Metal Foil & Fair-Price Shield
![SliceDrop Main Studio with Nvidia Brushed-Metal Foil Card and Fair-Price Shield](docs/screenshots/01-main-foil-shield.png)

### 2. Wise-Style KRW FX + Smart Spare Change Payment Sheet
![SliceDrop Smart Spare Change Payment Sheet in KRW with Locked Investments](docs/screenshots/02-smart-spend-fx.png)

### 3. Gift Wrapped & Ready — Live 1200×630 Canvas Foil PNG, Gift Link & Solana Blink
![SliceDrop Wrapped Gift View with 1200x630 Canvas Foil PNG and Blink Links](docs/screenshots/03-wrapped-blink-png.png)

- **Human-Centered Pruning Pass**: Audited through a strict non-crypto beginner lens — removed duplicate wallet CTAs on screen 1, added a 1-line positioning whisper above the foil card, collapsed wrapped-view badge/button clutter into one calm verified summary + readable `/g/sd_...` link + primary action pair, localized every Smart Spare Change fee/savings/shortfall figure to the active display currency (`USD`/`KRW`/`EUR`/`JPY`), replaced raw status strings with calm human text, and converted `Fair-Price Receipt ⓘ` into a non-obscuring right-side slide-over drawer on desktop (`>= 960px`) while retaining a smooth bottom sheet on mobile.

### 4. Recipient Unwrap Page (`/g/:id`) & Desktop Split Fair-Price Receipt Drawer ⓘ
![SliceDrop Recipient Unwrap Page Beside Open Fair-Price Receipt Drawer with Persisted Mainnet Simulation](docs/screenshots/04-unwrap-receipt.png)

---

## CoinGecko 6-Endpoint Architecture

SliceDrop is engineered for full **CoinGecko Analyst / Pro API** depth when `COINGECKO_API_KEY` is configured, while seamlessly degrading to **100% live zero-key CoinGecko Public + GeckoTerminal + Jupiter Swap v1** data with zero hardcoded prices.

| # | Consumer Feature | CoinGecko Analyst / Pro Endpoint | Zero-Key Live Fallback |
| --- | --- | --- | --- |
| 1 | RWA Gift Card Catalog (`NVDAx`, `GLDx`, `TSLAx`, `AAPLx`) | `GET /rwas/issuers/xstocks-ecosystem` & `GET /rwas/markets` | CoinGecko Public `/coins/markets?sparkline=true` + GeckoTerminal `/networks/solana/tokens/multi/{mints}` |
| 2 | Live Fair-Price Shield Comparison | `GET /rwas/{id}` & `GET /rwas/{id}/tickers` | CoinGecko Public `/simple/price` + live Jupiter Swap v1 `/swap/v1/quote` |
| 3 | Sparkline & "$10 Then → Now" Story | `GET /rwas/{id}/market_chart?vs_currency=usd&days=365` | GeckoTerminal 90d daily `/ohlcv/day` + CoinGecko 7d 168-pt sparkline |
| 4 | Smart Spare Change Wallet Protection | `GET /onchain/wallets/{address}/balances?networks=solana` & `/pnl` | Solana Mainnet RPC `getTokenAccountsByOwner` + live market pricing |
| 5 | Vetted High-Liquidity `Safe Pick` | `GET /onchain/pools/megafilter?networks=solana&checks=good_gt_score` | GeckoTerminal Solana trending pools + $500k liquidity / safety filter + canonical `JUP` |
| 6 | 4-Currency FX (`USD`/`KRW`/`EUR`/`JPY`) & Insights | `GET /simple/price`, `GET /insights?coin_id={id}`, `GET /news` | CoinGecko Public `/simple/price` (+ live FX failover) + deterministic market insights |

All pages, receipts, SVG OpenGraph cards, and 1200×630 Canvas PNG exports prominently credit **[Data powered by CoinGecko](https://www.coingecko.com/en/api)**.

---

## Solana Architecture & Verification Proof

- **Zero External Dependencies**: Pure ESM (`Node.js 20+/24` + `Cloudflare Workers`), pure WebCrypto Ed25519, vanilla HTML/CSS/JS + HTML5 Canvas. `dependencies: {}` and `devDependencies: {}`.
- **Live Mainnet Swap Verification (`POST /api/gift/drop` server-side dry-run persisted in KV)**: Builds a real Jupiter Swap v1 `VersionedTransaction` (`USDC -> NVDAx`, etc.), executes a 0-cost `simulateTransaction` dry-run server-side against Solana Mainnet RPC (`err: null`, real `unitsConsumed`), and persists the verified simulation summary in KV so `/g/:id` recipients can inspect it directly inside `Fair-Price Receipt ⓘ`.
- **Solana Actions v2.1.3 Action Chaining**:
  - `GET /actions.json` — Discovery manifest mapping `/g/*` to `/api/actions/gift/*`
  - `GET /api/actions/gift/:id` — Action metadata card with dynamic 1200×630 Foil SVG icon (`/api/card-svg/:id`) and dual actions (Devnet Claim Memo & Mainnet Matching Buy)
  - `POST /api/actions/gift/:id` — Returns `type: "transaction"` + `links.next: { type: "post", href: "/api/actions/gift/:id/unwrapped" }`
  - `POST /api/actions/gift/:id/unwrapped` — Marks gift `UNWRAPPED` in KV and returns `type: "completed"` with live CoinGecko valuation
- **Pure WebCrypto Ed25519 Devnet Gift Memo Receipt**:
  - Canonical memo format: `SLICEDROP|v1|<giftId>|<sym>|<usd>|<fairDiffBps>|<msgHash>`
  - Signed with native `crypto.subtle` Ed25519 (RFC 8410 PKCS#8) and self-verified before broadcast attempt to Solana Devnet.
  - **Honesty Guarantee**: Never fakes on-chain confirmation or Solscan links if the Devnet signer awaits faucet SOL — displays `Confirmed on Devnet` (with Devnet Solscan link) once broadcast, or `Ed25519 Signed & Verified · Devnet Ready (Awaiting Faucet)` (backed by cryptographically self-verified Ed25519 signature) while awaiting faucet funding.

---

## Project Structure

```text
├── public/
│   ├── index.html          # Zero-jargon 5-second studio, wrapped view, unwrap view, 2 bottom sheets
│   ├── styles.css          # Apple Cash × Wise FX visual system + 5 luxury foil finishes + 15° tilt
│   ├── app.js              # State machine, carousel, Fair-Price Shield, Smart Spare Change, unwrap flow
│   ├── foil-canvas.js      # Pure HTML5 Canvas 1200×630 holographic foil PNG generator & downloader
│   └── wallet.js           # Non-custodial Phantom/Solflare/Backpack connector + Demo Wallet mode
├── src/
│   ├── worker.mjs          # Cloudflare Worker entrypoint + dynamic OpenGraph /g/:id injector
│   ├── contracts/          # Canonical 5-card schema, FX formatter, CORS/Actions v2.1.3 headers
│   ├── clients/            # 6-endpoint CoinGecko Analyst/Pro + zero-key Public/GeckoTerminal client
│   ├── engine/             # Catalog orchestrator, Fair-Price Shield, Smart Spare Change classifier
│   ├── solana/             # Jupiter Swap v1 + Mainnet simulateTransaction & pure WebCrypto Ed25519 Memo
│   ├── routes/             # Core Gift API, 1200×630 SVG card renderer, Solana Actions v2.1.3 chaining
│   └── storage/            # Cloudflare KV persistence + edge cache adapter
├── test/
│   ├── catalog-shield.test.mjs  # Unit + live CoinGecko / Fair-Price Shield / Smart Spend tests
│   ├── actions-solana.test.mjs  # Ed25519 Memo, Mainnet simulation, Actions v2.1.3 chaining tests
│   └── e2e-visual.mjs           # Zero-dependency Chrome CDP live E2E + 4 screenshot capture
├── docs/screenshots/       # Captured live production screenshots (01..04)
└── wrangler.jsonc          # Cloudflare Workers + Assets + KV configuration
```

---

## Running & Verifying Locally

Requires **Node.js 20+ (24 recommended)** — no `npm install` needed!

```bash
# Run backend catalog, Fair-Price Shield, Smart Spare Change, Jupiter & Solana Actions tests
npm test

# Run zero-dependency headless Chrome CDP visual E2E suite against the live Worker
npm run test:e2e
```

---

## Attribution & License

- **Market & Price Data:** [Data powered by CoinGecko](https://www.coingecko.com/en/api)
- **License:** MIT
