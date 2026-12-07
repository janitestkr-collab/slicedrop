# SliceDrop — Submission & Quality Verification Checklist

**Live Production URL:** https://slicedrop.quiet-ledger-27a12e8884b5.workers.dev  
**Verified Live Gift Demo (`/g/:id`):** https://slicedrop.quiet-ledger-27a12e8884b5.workers.dev/g/sd_877hg5bp  
**Verified Live Blink Action:** https://slicedrop.quiet-ledger-27a12e8884b5.workers.dev/api/actions/gift/sd_877hg5bp  
**Market Data Attribution:** [Data powered by CoinGecko](https://www.coingecko.com/en/api)

---

## 1. Consumer Apps UX & Visual Polish

- [x] **5-Second Flow**: Pick card -> pick `$5`/`$10`/`$25` -> tap `Wrap & Drop Gift Card` (no mandatory typing or wallet install).
- [x] **5 Brushed-Metal / Holographic Foil Cards**: `Nvidia` (`emerald-silver`), `Gold` (`champagne-gold`), `Tesla` (`crimson-slate`), `Apple` (`titanium-silver`), `Safe Pick` (`prism-iridescent`) in `1.62:1` ratio with 15° pointer tilt (`prefers-reduced-motion` honored).
- [x] **Strict Zero Crypto Jargon on Default First Screen**: Automated E2E regex verified 0 occurrences of `Mint`, `Slippage`, `bps`, `TVL`, `AMM`, `ATA`, `SPL`, `Token-2022`, `RPC`, `Lamports`, `CU`, `VersionedTransaction`, or `Solscan` on the visible default studio view.
- [x] **Progressive Disclosure Drawer & Sheet**:
  - `Fair-Price Receipt ⓘ` (closed by default): Renders as a non-obscuring right-side slide-over drawer on desktop (`>= 960px`, showing the unwrapped foil card beside the receipt with zero overlap) and a smooth bottom sheet on mobile (`< 960px`). Displays CoinGecko Reference vs Solana DEX Execution price bar, interactive `Preview Weekend Markup (+2.45%)` toggle, live insight, server-verified Mainnet swap simulation (`Verified PASS · <CU> CU · <DEX>`), honest Ed25519 receipt status (`Ed25519 Signed & Verified · Devnet Ready (Awaiting Faucet)`), real HTTP-200 provenance pills, and CoinGecko link.
  - `Change Payment Token` (closed by default): Smart Spare Change displaying crisp vector badges (`Best to pay with`, `High hidden fee`, visibly disabled `Investment — protected` rows) with 100% localized currency figures (`Saves ~₩2,372`, `Needs ₩4,744 more`, `~₩53 estimated`) matching the active currency.
- [x] **W4 Human-Centered Pruning Pass**: Removed duplicate `Try Demo Wallet` CTA on screen 1, added crisp 1-line positioning whisper above the foil card, consolidated wrapped-view pills/buttons into 1 calm verified summary line + readable `/g/sd_877hg5bp` link + clean primary action pair + subtle inline utility links, eliminated raw enum text, and added 1-request `sessionStorage` caching for zero-429 CoinGecko resilience.
- [x] **Wise-Style 4-Currency FX**: `USD` / `KRW` / `EUR` / `JPY` live switching with 160ms odometer transition (verified live `₩13,176` for `$10` in E2E).
- [x] **1200×630 HTML5 Canvas Foil PNG**: Live rendered & downloadable PNG verified at exact `1200×630` pixels (`1,091,703 B`, well above 25 KB threshold).
- [x] **Responsive Zero Overflow**: Verified `scrollWidth <= innerWidth` at both `1440×900` desktop (`1440 <= 1440`) and `390×844` mobile (`390 <= 390`) across all 5 card themes.

## 2. CoinGecko Integration & Attribution

- [x] **Official Attribution Everywhere**: `Data powered by CoinGecko` (`https://www.coingecko.com/en/api`) visible in main footer, `Fair-Price Receipt ⓘ` bottom sheet, 1200×630 Canvas PNG, 1200×630 SVG OpenGraph cards, Solana Action descriptions, API responses, and `README.md`.
- [x] **6 CoinGecko Analyst/Pro Endpoints Supported**: RWA ecosystem/markets, RWA detail/tickers, RWA historical market chart, Solana wallet balances & PnL, Solana megafilter safe-pick screening, and multi-currency FX + insights.
- [x] **Zero-Key Live Resilience**: Verified live production operation on Cloudflare Workers without paid API keys (server-side live Jupiter Swap v1 quotes + live FX + honest `UNAVAILABLE` reference fallback on shared-IP 429s + single-request browser CoinGecko enrichment delivering 32-point sparklines and live CoinGecko vs DEX spreads; auto-promotes server-side when `COINGECKO_API_KEY` is configured).

## 3. Solana On-Chain & Blinks Verification

- [x] **Mainnet Jupiter Swap v1 `simulateTransaction` (Server-Verified & Persisted in KV)**: `POST /api/gift/drop` executes a 0-cost Solana Mainnet Jupiter Swap v1 `simulateTransaction` dry-run server-side (never trusting client-supplied proofs) and persists the verified simulation summary (`passed: true`, `unitsConsumed`, `usedDemoSimulationWallet`) in KV for `/g/:id` inspection.
- [x] **Solana Actions v2.1.3 Action Chaining**:
  - `GET /actions.json` returns valid rules manifest (HTTP 200).
  - `GET /api/actions/gift/sd_877hg5bp` returns `type: "action"` with dynamic `/api/card-svg/sd_877hg5bp` icon and dual actions (HTTP 200).
  - `POST /api/actions/gift/sd_877hg5bp` returns `type: "transaction"` with base64 legacy Memo transaction (`X-Blockchain-Ids` scoped to Devnet; `?mode=buy` scoped to Mainnet) and `links.next: { type: "post", href: "/api/actions/gift/sd_877hg5bp/unwrapped" }` (HTTP 200).
  - `X-Action-Version: 2.1.3` and `X-Blockchain-Ids` headers exposed via CORS.
- [x] **Pure WebCrypto Ed25519 Devnet Receipt Honesty**:
  - Production `GET /api/health` verified `kvBacked: true`, `devnetSignerConfigured: true`, `devnetSignerPublicKey: HNGrSMLx4ZD5SJa4xcaCebmMXXm6iwUMeMF5kZ5NdBQB`.
  - Signatures are cryptographically self-verified via WebCrypto Ed25519 and status is reported honestly (`Ed25519 Signed & Verified · Devnet Ready (Awaiting Faucet)`) without ever fabricating Solscan confirmation links.
- [x] **Dynamic OpenGraph Unwrap Page (`/g/:id`)**:
  - Verified live `GET /g/sd_877hg5bp` returns HTTP 200 with dynamic `og:title` (`Alex sent you a $10 Nvidia Gift Card — SliceDrop`) and `og:image` (`/api/card-svg/sd_877hg5bp`).

## 4. Automated Live E2E & Visual Evidence

- [x] `node test/e2e-visual.mjs` passed 100% against `https://slicedrop.quiet-ledger-27a12e8884b5.workers.dev` with **0 console errors** and **0 uncaught page exceptions**.
- [x] All 4 live production screenshots captured and visually inspected:
  - `docs/screenshots/01-main-foil-shield.png`
  - `docs/screenshots/02-smart-spend-fx.png`
  - `docs/screenshots/03-wrapped-blink-png.png`
  - `docs/screenshots/04-unwrap-receipt.png`
- [x] **Broadcast Live Demo Video Verified (`10/10 Automated Gates + 18/18 Keyframe Visual Audit`)**:
  - `docs/demo-slicedrop.mp4` (`152.881 s`, `15.39 MB`, `1920×1080` `30 fps` H.264 `yuv420p` + AAC `48 kHz` `192 kbps`, `-13.9 LUFS`, `-0.5 dB` peak, `0` silence gaps)
  - Source manifest & QA report: `docs/video-manifest-slicedrop.json`, `docs/video-qa-slicedrop.md`

## 5. Cost ₩0, Privacy & Security Hygiene

- [x] **₩0 Spend**: Zero paid APIs, zero external CDN scripts, zero npm packages (`dependencies: {}`, `devDependencies: {}`), deployed on free Cloudflare Workers + KV tier.
- [x] **Zero Secrets in Repository**: Private Devnet Ed25519 seed stored exclusively as Cloudflare Worker secret (`DEVNET_SIGNER_SEED_HEX`); never committed or logged.
- [x] **Zero PII / Local Paths**: Verified no personal email addresses, private keys, or local filesystem paths in `public/`, `README.md`, `SUBMISSION-CHECKLIST.md`, or `docs/`.
- [x] **Non-Custodial**: Browser wallet connector (`public/wallet.js`) only requests standard wallet provider connections; never handles or stores user private keys.
