/**
 * SliceDrop — Catalog, Fair-Price Shield, Smart Spare Change & KV Store Test Suite
 * Pure Node 24 ESM (`node:assert/strict`), zero external dependencies.
 */

import assert from 'node:assert/strict';

import {
  CANONICAL_GIFT_CARDS,
  COINGECKO_ATTRIBUTION,
  GIFT_KV_TTL_SECONDS,
  SOLANA_CONSTANTS,
} from '../src/contracts/gift-schema.mjs';
import { createCoinGeckoClient } from '../src/clients/coingecko.mjs';
import {
  evaluateFairPrice,
  isUsEquityWeekendWindow,
} from '../src/engine/fair-price.mjs';
import {
  analyzeSmartSpareChange,
  classifyWalletHoldings,
} from '../src/engine/smart-spend.mjs';
import { getCardById, getLiveCatalog } from '../src/engine/catalog.mjs';
import { createGiftStore } from '../src/storage/kv-gifts.mjs';

const FORBIDDEN_JARGON_RE = /\b(bps|tvl|amm|ata|slippage|mint)\b/i;

function assertNoJargon(text, label) {
  assert.equal(typeof text, 'string', `${label} must be a string`);
  assert.equal(
    FORBIDDEN_JARGON_RE.test(text),
    false,
    `${label} contains forbidden crypto jargon: "${text}"`
  );
}

let passed = 0;
async function runTest(name, fn) {
  const start = Date.now();
  await fn();
  const elapsed = Date.now() - start;
  passed += 1;
  console.log(`PASS [${passed}] ${name} (${elapsed}ms)`);
}

let liveCatalog = null;
let weekendCatalog = null;
let demoSmartSpend = null;

// ---------------------------------------------------------------------------
// 1. Live Catalog Test
// ---------------------------------------------------------------------------
await runTest('1. Live getLiveCatalog() returns 5 Jupiter-routable cards, sparklines & live 4-currency FX', async () => {
  liveCatalog = await getLiveCatalog({
    currency: 'USD',
    amountUsd: 10,
    simulateWeekend: false,
    forceRefresh: true,
  });

  assert.equal(liveCatalog.cards.length, 5, 'Expected 5 cards in catalog');
  assert.deepEqual(
    liveCatalog.cards.map((c) => c.id),
    ['nvda', 'gold', 'tsla', 'aapl', 'safe-pick'],
    'Cards must follow exact canonical order'
  );
  assert.deepEqual(liveCatalog.attribution, COINGECKO_ATTRIBUTION);

  // Verify live 4-currency FX
  assert.equal(liveCatalog.fx.live, true, 'FX rates should come from live CoinGecko API');
  for (const code of ['USD', 'KRW', 'EUR', 'JPY']) {
    const rate = liveCatalog.fx.rates[code];
    assert.ok(
      Number.isFinite(rate) && rate > 0,
      `FX rate for ${code} must be positive finite number, got ${rate}`
    );
  }
  assert.equal(liveCatalog.fx.rates.USD, 1);
  assert.ok(liveCatalog.fx.rates.KRW > 800 && liveCatalog.fx.rates.KRW < 2500);
  assert.ok(liveCatalog.fx.rates.EUR > 0.5 && liveCatalog.fx.rates.EUR < 1.5);
  assert.ok(liveCatalog.fx.rates.JPY > 80 && liveCatalog.fx.rates.JPY < 260);

  // Verify every card has live positive price, Jupiter routing, real sparkline & story
  for (const card of liveCatalog.cards) {
    assert.equal(
      card.jupiterRoutable,
      true,
      `Card ${card.id} (${card.symbol}) must be Jupiter-routable`
    );
    assert.ok(
      Number.isFinite(card.priceUsd) && card.priceUsd > 0,
      `Card ${card.id} priceUsd must be positive, got ${card.priceUsd}`
    );
    assert.ok(
      Number.isFinite(card.referencePriceUsd) && card.referencePriceUsd > 0,
      `Card ${card.id} referencePriceUsd must be positive`
    );
    assert.ok(
      Number.isFinite(card.estimatedTokens) && card.estimatedTokens > 0,
      `Card ${card.id} estimatedTokens must be positive`
    );
    assert.ok(
      Array.isArray(card.sparkline) && card.sparkline.length >= 2,
      `Card ${card.id} must have real sparkline points, got ${card.sparkline?.length}`
    );
    for (const pt of card.sparkline) {
      assert.ok(Number.isFinite(pt) && pt > 0, `Card ${card.id} sparkline point must be > 0`);
    }
    assert.ok(
      card.chart && card.chart.source !== 'unavailable',
      `Card ${card.id} chart must use real market source`
    );
    assert.ok(
      typeof card.chart.storyLine === 'string' && card.chart.storyLine.includes('$10'),
      `Card ${card.id} storyLine should describe $10 performance`
    );
    assert.equal(card.insightSource, 'coingecko-public-metrics');
  }

  // Verify 90s cache works & currency conversion requires 0 upstream calls
  const krwCatalog = await getLiveCatalog({
    currency: 'KRW',
    amountUsd: 10,
    simulateWeekend: false,
  });
  assert.equal(krwCatalog.cached, true, 'Second catalog call should hit 90s cache');
  assert.equal(krwCatalog.currency, 'KRW');
  assert.ok(krwCatalog.formattedGiftAmount.startsWith('\u20a9'));

  // Verify getCardById helper
  const goldCard = await getCardById({ cardId: 'gold', currency: 'EUR' });
  assert.ok(goldCard, 'getCardById("gold") should resolve');
  assert.equal(goldCard.id, 'gold');
  assert.ok(goldCard.formattedPrice.startsWith('€'));

  console.log(
    '   Live metrics:',
    liveCatalog.cards
      .map(
        (c) =>
          `${c.symbol}=$${c.priceUsd.toFixed(2)} (${c.fairPrice.status} ${c.fairPrice.diffPct >= 0 ? '+' : ''}${c.fairPrice.diffPct}%, ${c.chart.horizonLabel}:${c.sparkline.length}pts)`
      )
      .join(' | ')
  );
  console.log(
    `   Live FX: 1 USD = \u20a9${liveCatalog.fx.rates.KRW} | €${liveCatalog.fx.rates.EUR} | ¥${liveCatalog.fx.rates.JPY} | Provenance entries: ${liveCatalog.provenance.length}`
  );
});

// ---------------------------------------------------------------------------
// 2. Fair-Price Shield Unit + Live Weekend Preview Tests
// ---------------------------------------------------------------------------
await runTest('2. Fair-Price Shield unit rules, UTC weekend window & live simulateWeekend preview', async () => {
  const nvdaCard = CANONICAL_GIFT_CARDS.find((c) => c.id === 'nvda');
  const goldCard = CANONICAL_GIFT_CARDS.find((c) => c.id === 'gold');

  // UTC weekend boundaries
  assert.equal(isUsEquityWeekendWindow(new Date('2026-12-04T20:59:00Z')), false, 'Fri 20:59 UTC is open');
  assert.equal(isUsEquityWeekendWindow(new Date('2026-12-04T21:00:00Z')), true, 'Fri 21:00 UTC is closed');
  assert.equal(isUsEquityWeekendWindow(new Date('2026-12-05T15:00:00Z')), true, 'Saturday UTC is closed');
  assert.equal(isUsEquityWeekendWindow(new Date('2026-12-06T12:00:00Z')), true, 'Sunday UTC is closed');
  assert.equal(isUsEquityWeekendWindow(new Date('2026-12-07T13:29:00Z')), true, 'Mon 13:29 UTC is pre-open');
  assert.equal(isUsEquityWeekendWindow(new Date('2026-12-07T13:30:00Z')), false, 'Mon 13:30 UTC is open');

  // Fair price (+0.11% -> FAIR)
  const fair = evaluateFairPrice({
    card: nvdaCard,
    referencePriceUsd: 100,
    executionPriceUsd: 100.11,
    now: new Date('2026-12-07T16:00:00Z'),
  });
  assert.equal(fair.status, 'FAIR');
  assert.equal(fair.badgeColor, 'green');
  assert.equal(fair.shortLabel, 'Fair Price Now');
  assert.equal(fair.diffPct, 0.11);
  assert.equal(fair.diffBps, 11);
  assert.equal(fair.badgeText, 'Fair Price Now · +0.11% vs market');
  assert.equal(fair.recommendedAlternativeCardId, null);

  // Elevated (+1.10% -> ELEVATED)
  const elevated = evaluateFairPrice({
    card: nvdaCard,
    referencePriceUsd: 100,
    executionPriceUsd: 101.1,
    now: new Date('2026-12-07T16:00:00Z'),
  });
  assert.equal(elevated.status, 'ELEVATED');
  assert.equal(elevated.badgeColor, 'amber');
  assert.equal(elevated.shortLabel, 'Slight Markup');

  // Discount (-0.80% -> DISCOUNT)
  const discount = evaluateFairPrice({
    card: nvdaCard,
    referencePriceUsd: 100,
    executionPriceUsd: 99.2,
    now: new Date('2026-12-07T16:00:00Z'),
  });
  assert.equal(discount.status, 'DISCOUNT');
  assert.equal(discount.badgeColor, 'green');
  assert.equal(discount.shortLabel, 'Below Reference');

  // Weekend markup (+2.45% -> MARKUP_WARNING, recommends gold)
  const weekendMarkup = evaluateFairPrice({
    card: nvdaCard,
    referencePriceUsd: 100,
    executionPriceUsd: 102.45,
    now: new Date('2026-12-06T16:00:00Z'),
  });
  assert.equal(weekendMarkup.status, 'MARKUP_WARNING');
  assert.equal(weekendMarkup.badgeColor, 'orange');
  assert.equal(weekendMarkup.shortLabel, 'Weekend Markup');
  assert.equal(weekendMarkup.recommendedAlternativeCardId, 'gold');
  assert.equal(weekendMarkup.recommendedAlternativeLabel, 'Try Gold Instead');

  // Gold high markup recommends safe-pick
  const goldMarkup = evaluateFairPrice({
    card: goldCard,
    referencePriceUsd: 350,
    executionPriceUsd: 360,
    now: new Date('2026-12-07T16:00:00Z'),
  });
  assert.equal(goldMarkup.status, 'MARKUP_WARNING');
  assert.equal(goldMarkup.recommendedAlternativeCardId, 'safe-pick');
  assert.equal(goldMarkup.recommendedAlternativeLabel, 'Try Safe Pick');

  // Live simulateWeekend: true catalog preview uses separate cache key & reuses live market data
  weekendCatalog = await getLiveCatalog({
    currency: 'USD',
    amountUsd: 10,
    simulateWeekend: true,
    forceRefresh: false,
  });
  assert.equal(weekendCatalog.cached, false, 'Weekend preview must use its own separate cache key');
  const weekendCatalogCached = await getLiveCatalog({
    currency: 'USD',
    amountUsd: 10,
    simulateWeekend: true,
  });
  assert.equal(weekendCatalogCached.cached, true, 'Second weekend preview call should hit weekend cache');
  const liveNvdaWeekend = weekendCatalog.cards.find((c) => c.id === 'nvda');
  const liveGoldWeekend = weekendCatalog.cards.find((c) => c.id === 'gold');
  assert.equal(liveNvdaWeekend.fairPrice.status, 'MARKUP_WARNING');
  assert.equal(liveNvdaWeekend.fairPrice.simulatedWeekendPreview, true);
  assert.equal(liveNvdaWeekend.fairPrice.recommendedAlternativeCardId, 'gold');
  assert.equal(liveNvdaWeekend.fairPrice.recommendedAlternativeLabel, 'Try Gold Instead');
  assert.equal(liveGoldWeekend.fairPrice.simulatedWeekendPreview, false);
  assert.ok(
    ['FAIR', 'DISCOUNT'].includes(liveGoldWeekend.fairPrice.status),
    `Expected gold to stay fair during weekend preview, got ${liveGoldWeekend.fairPrice.status} (${liveGoldWeekend.fairPrice.diffPct}%)`
  );
});

// ---------------------------------------------------------------------------
// 3. Smart Spare Change Tests (Live-Priced Demo + Classification Unit + Live RPC)
// ---------------------------------------------------------------------------
await runTest('3. Smart Spare Change demo mode (live prices), +40% PnL lock & live wallet scan', async () => {
  demoSmartSpend = await analyzeSmartSpareChange({
    walletAddress: 'demo',
    amountUsd: 10,
  });

  assert.equal(demoSmartSpend.mode, 'demo');
  assert.equal(demoSmartSpend.walletAddress, 'demo');
  assert.equal(demoSmartSpend.amountUsd, 10);
  assert.equal(demoSmartSpend.tokens.length, 5);
  assert.deepEqual(demoSmartSpend.attribution, COINGECKO_ATTRIBUTION);

  const nvdaTok = demoSmartSpend.tokens.find((t) => t.symbol === 'NVDAx');
  const gldTok = demoSmartSpend.tokens.find((t) => t.symbol === 'GLDx');
  const jupTok = demoSmartSpend.tokens.find((t) => t.symbol === 'JUP');
  const usdcTok = demoSmartSpend.tokens.find((t) => t.symbol === 'USDC');
  const thinTok = demoSmartSpend.tokens.find((t) => t.status === 'HIGH_FEE');

  // Verify live prices match live catalog prices closely (not hardcoded constants!)
  const liveNvda = liveCatalog.cards.find((c) => c.id === 'nvda');
  const liveGold = liveCatalog.cards.find((c) => c.id === 'gold');
  assert.ok(nvdaTok && Math.abs(nvdaTok.priceUsd - liveNvda.dexPriceUsd) / liveNvda.dexPriceUsd < 0.03);
  assert.ok(gldTok && Math.abs(gldTok.priceUsd - liveGold.dexPriceUsd) / liveGold.dexPriceUsd < 0.03);

  // Locks NVDAx & GLDx as PROTECTED (selectable: false)
  assert.equal(nvdaTok.status, 'PROTECTED');
  assert.equal(nvdaTok.selectable, false);
  assert.equal(nvdaTok.badge, '🔒 Investment — protected');

  assert.equal(gldTok.status, 'PROTECTED');
  assert.equal(gldTok.selectable, false);
  assert.equal(gldTok.badge, '🔒 Investment — protected');
  assert.equal(demoSmartSpend.protectedCount, 2);

  // Flags thin token as HIGH_FEE
  assert.ok(thinTok, 'Demo wallet must include a HIGH_FEE thin-pool token');
  assert.equal(thinTok.badge, '⚠️ High hidden fee');
  assert.equal(thinTok.selectable, true);
  assert.ok(thinTok.estimatedFeeUsd >= 1.5, `Expected thin fee >= $1.50, got ${thinTok.estimatedFeeUsd}`);

  // Picks BEST spendable token with savedUsdEstimate > 0
  assert.ok(demoSmartSpend.recommendation, 'Demo wallet must recommend a BEST token');
  assert.equal(demoSmartSpend.recommendation.status, 'BEST');
  assert.equal(demoSmartSpend.recommendation.badge, '🟢 Best to pay with');
  assert.ok(['JUP', 'USDC'].includes(demoSmartSpend.recommendation.symbol));
  assert.ok(jupTok && ['BEST', 'OK'].includes(jupTok.status));
  assert.ok(usdcTok && ['BEST', 'OK'].includes(usdcTok.status));
  assert.ok(
    demoSmartSpend.savedUsdEstimate > 0,
    `Expected positive savedUsdEstimate, got ${demoSmartSpend.savedUsdEstimate}`
  );

  // Unit-test live classification rules including +40% PnL lock & dust filter (<$0.50)
  const unitClassified = classifyWalletHoldings({
    amountUsd: 10,
    holdings: [
      {
        mint: SOLANA_CONSTANTS.WSOL_MINT,
        symbol: 'SOL',
        name: 'Solana',
        decimals: 9,
        uiAmount: 2,
        priceUsd: 60,
        valueUsd: 120,
        liquidityUsd: 250_000_000,
        pnlPct: 40, // >= +25% must lock as PROTECTED!
      },
      {
        mint: SOLANA_CONSTANTS.USDC_MINT,
        symbol: 'USDC',
        name: 'USD Coin',
        decimals: 6,
        uiAmount: 25,
        priceUsd: 1,
        valueUsd: 25,
        liquidityUsd: 500_000_000,
        pnlPct: 0,
      },
      {
        mint: SOLANA_CONSTANTS.JUP_MINT,
        symbol: 'JUP',
        name: 'Jupiter',
        decimals: 6,
        uiAmount: 100,
        priceUsd: 0.2,
        valueUsd: 20,
        liquidityUsd: 3_000_000,
        pnlPct: 5,
      },
      {
        mint: 'ThinToken1111111111111111111111111111111111',
        symbol: 'MICRO',
        name: 'Micro Pool',
        decimals: 6,
        uiAmount: 1000,
        priceUsd: 0.02,
        valueUsd: 20,
        liquidityUsd: 40_000, // < $250k -> HIGH_FEE
        pnlPct: -5,
      },
      {
        mint: 'DustToken1111111111111111111111111111111111',
        symbol: 'DUST',
        name: 'Tiny Dust',
        decimals: 6,
        uiAmount: 1,
        priceUsd: 0.1,
        valueUsd: 0.1, // < $0.50 -> excluded
        liquidityUsd: 500_000,
      },
    ],
  });

  const solWinner = unitClassified.tokens.find((t) => t.symbol === 'SOL');
  assert.equal(solWinner.status, 'PROTECTED', '+40% PnL holding must be locked as PROTECTED');
  assert.equal(solWinner.selectable, false);
  assert.equal(unitClassified.tokens.find((t) => t.symbol === 'DUST'), undefined, 'Holdings < $0.50 must be excluded');
  assert.equal(unitClassified.recommendation.symbol, 'USDC', 'Lowest fee spendable token (USDC) must win BEST');
  assert.equal(unitClassified.tokens.find((t) => t.symbol === 'MICRO').status, 'HIGH_FEE');
  assert.ok(unitClassified.savedUsdEstimate > 1);

  // Live Mainnet RPC check on verified active Solana wallet (SPL + Token-2022)
  const liveWallet = await analyzeSmartSpareChange({
    walletAddress: SOLANA_CONSTANTS.DEMO_SIM_WALLET,
    amountUsd: 10,
  });
  assert.equal(liveWallet.mode, 'live');
  assert.equal(liveWallet.walletAddress, SOLANA_CONSTANTS.DEMO_SIM_WALLET);
  assert.ok(Array.isArray(liveWallet.tokens) && liveWallet.tokens.length >= 1, 'Live wallet should return >= 1 holding');
  assert.ok(liveWallet.recommendation, 'Verified Mainnet wallet with SOL should have a BEST recommendation');

  console.log(`   Demo summary: "${demoSmartSpend.summaryLine}"`);
  console.log(`   Live wallet (${SOLANA_CONSTANTS.DEMO_SIM_WALLET.slice(0, 8)}...): ${liveWallet.tokens.length} classified holdings -> "${liveWallet.summaryLine}"`);
});

// ---------------------------------------------------------------------------
// 4. KV Gift Store Roundtrip Tests (Memory Fallback + Mock Cloudflare KV)
// ---------------------------------------------------------------------------
await runTest('4. KV Gift Store save / get / markGiftUnwrapped roundtrip (memory + KV binding)', async () => {
  // 4A. In-memory fallback
  const memStore = createGiftStore({ __memoryNamespace: 'test-mem' });
  assert.equal(memStore.isKvBacked, false);

  const saved = await memStore.saveGift({
    id: 'sd_test1234',
    cardId: 'nvda',
    symbol: 'NVDAx',
    amountUsd: 10,
    senderName: 'Alex',
    note: 'Happy birthday!',
  });
  assert.equal(saved.id, 'sd_test1234');
  assert.equal(saved.status, 'wrapped');
  assert.equal(saved.unwrapCount, 0);

  const fetched = await memStore.getGift('sd_test1234');
  assert.equal(fetched.id, 'sd_test1234');
  assert.equal(fetched.note, 'Happy birthday!');

  const unwrapped = await memStore.markGiftUnwrapped('sd_test1234', {
    claimerWallet: SOLANA_CONSTANTS.DEMO_SIM_WALLET,
    claimTxSignature: '5TestSig1111',
  });
  assert.equal(unwrapped.status, 'unwrapped');
  assert.equal(unwrapped.unwrapCount, 1);
  assert.ok(unwrapped.unwrappedAt);
  assert.equal(unwrapped.claimerWallet, SOLANA_CONSTANTS.DEMO_SIM_WALLET);

  const missing = await memStore.markGiftUnwrapped('sd_does_not_exist');
  assert.equal(missing, null);

  // Cache helper roundtrip (never touches KV)
  await memStore.putCachedJson('test-cache-key', { hello: 'world' }, 60);
  const cachedVal = await memStore.getCachedJson('test-cache-key');
  assert.deepEqual(cachedVal, { hello: 'world' });

  // 4B. Mock Cloudflare KV namespace verification
  const kvMap = new Map();
  let lastTtl = null;
  let kvPutCalls = 0;
  const mockKv = {
    async get(key) {
      return kvMap.has(key) ? kvMap.get(key) : null;
    },
    async put(key, value, opts) {
      kvPutCalls += 1;
      lastTtl = opts?.expirationTtl ?? null;
      kvMap.set(key, value);
    },
  };

  const kvStore = createGiftStore({
    SLICEDROP_GIFTS: mockKv,
    __memoryNamespace: 'test-kv',
  });
  assert.equal(kvStore.isKvBacked, true);

  await kvStore.saveGift({ id: 'sd_kv9999', cardId: 'gold', amountUsd: 25 });
  assert.equal(lastTtl, GIFT_KV_TTL_SECONDS, 'KV TTL must match GIFT_KV_TTL_SECONDS (30 days)');
  assert.ok(kvMap.has('gift:sd_kv9999'), 'KV key must follow gift:{id} format');

  const kvFetched = await kvStore.getGift('sd_kv9999');
  assert.equal(kvFetched.cardId, 'gold');

  const kvUnwrapped = await kvStore.markGiftUnwrapped('sd_kv9999', {
    devnetUnwrapSignature: 'DevSig999',
  });
  assert.equal(kvUnwrapped.status, 'unwrapped');
  assert.equal(kvUnwrapped.unwrapCount, 1);

  const putsBeforeCache = kvPutCalls;
  await kvStore.putCachedJson('catalog-no-kv-writes', { ok: true }, 90);
  assert.equal(kvPutCalls, putsBeforeCache, 'putCachedJson must NEVER waste KV writes');
});

// ---------------------------------------------------------------------------
// 5. Zero Crypto Jargon Check on First-Screen User-Facing Fields
// ---------------------------------------------------------------------------
await runTest('5. Zero crypto jargon across first-screen card fields & Smart Spare Change copy', async () => {
  for (const catalog of [liveCatalog, weekendCatalog]) {
    for (const card of catalog.cards) {
      assertNoJargon(card.badgeText, `${card.id}.badgeText`);
      assertNoJargon(card.shortLabel, `${card.id}.shortLabel`);
      assertNoJargon(card.fairPrice.explanation, `${card.id}.fairPrice.explanation`);
      assertNoJargon(card.subtitle, `${card.id}.subtitle`);
      assertNoJargon(card.insight, `${card.id}.insight`);
      assertNoJargon(card.chart.storyLine, `${card.id}.chart.storyLine`);
      if (card.fairPrice.recommendedAlternativeLabel) {
        assertNoJargon(
          card.fairPrice.recommendedAlternativeLabel,
          `${card.id}.recommendedAlternativeLabel`
        );
      }
    }
  }

  assertNoJargon(demoSmartSpend.summaryLine, 'demoSmartSpend.summaryLine');
  for (const token of demoSmartSpend.tokens) {
    assertNoJargon(token.badge, `token.${token.symbol}.badge`);
    assertNoJargon(token.reason, `token.${token.symbol}.reason`);
  }

  // Also sanity-check Analyst client initializes cleanly with optional API key
  const analystClient = createCoinGeckoClient({
    COINGECKO_API_KEY: 'CG-TEST-KEY-NO-REAL-CALL',
  });
  assert.equal(analystClient.useAnalyst, true);
  assert.equal(analystClient.tier, 'analyst');
});

console.log(`\nALL ${passed}/${passed} TESTS PASSED.`);
