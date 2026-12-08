/**
 * SliceDrop — Live Gift Card Catalog Orchestrator
 * Assembles the 5 live holographic gift cards (`nvda`, `gold`, `tsla`, `aapl`, `safe-pick`)
 * with real-time CoinGecko/GeckoTerminal prices, live Jupiter $10 USDC quotes,
 * real OHLCV sparklines, Fair-Price Shield verdicts, 1-line asset insights, and 4-currency FX.
 */

import {
  CANONICAL_GIFT_CARDS,
  COINGECKO_ATTRIBUTION,
  PRESET_AMOUNTS_USD,
  SLICEDROP_VERSION,
  SUPPORTED_CURRENCIES,
  formatCurrency,
  getCanonicalCard,
  normalizeCardId,
  normalizeCurrency,
  validateAmountUsd,
} from '../contracts/gift-schema.mjs';
import { createCoinGeckoClient } from '../clients/coingecko.mjs';
import { evaluateFairPrice } from './fair-price.mjs';
import { createGiftStore } from '../storage/kv-gifts.mjs';

const CATALOG_CACHE_TTL_SECONDS = 90;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function decorateForCurrency(baseCatalog, currencyCode) {
  const code = normalizeCurrency(currencyCode);
  const rates = baseCatalog.fx?.rates || {};
  const amountUsd = baseCatalog.amountUsd;

  const cards = baseCatalog.cards.map((card) => ({
    ...card,
    displayCurrency: code,
    formattedGiftAmount: formatCurrency(amountUsd, code, rates),
    formattedPrice: formatCurrency(card.priceUsd, code, rates),
    formattedThen10Now: formatCurrency(card.chart?.then10NowUsd ?? 10, code, rates),
  }));

  const formattedPresets = PRESET_AMOUNTS_USD.map((usd) => ({
    amountUsd: usd,
    formatted: formatCurrency(usd, code, rates),
  }));

  return {
    ...baseCatalog,
    currency: code,
    formattedGiftAmount: formatCurrency(amountUsd, code, rates),
    formattedPresets,
    cards,
  };
}

function dedupeProvenance(entries) {
  const seen = new Set();
  const out = [];
  for (const item of entries) {
    if (!item || !item.endpoint) continue;
    const key = `${item.tier}|${item.endpoint}|${item.status}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * Fetch and assemble the 5-card live catalog with 90s Edge/Memory caching
 * (separate cache key for `simulateWeekend`).
 */
export async function getLiveCatalog({
  env = {},
  currency = 'USD',
  amountUsd = 10,
  simulateWeekend = false,
  forceRefresh = false,
} = {}) {
  const cleanCurrency = normalizeCurrency(currency);
  const cleanAmountUsd = validateAmountUsd(amountUsd, 10);
  const simWeekend = Boolean(simulateWeekend);

  const store = createGiftStore(env);
  const cacheKey = `catalog:v1:amt=${cleanAmountUsd.toFixed(2)}:wknd=${simWeekend ? '1' : '0'}`;

  if (!forceRefresh) {
    const cached = await store.getCachedJson(cacheKey);
    if (cached && Array.isArray(cached.cards) && cached.cards.length === 5) {
      return decorateForCurrency({ ...cached, cached: true }, cleanCurrency);
    }
  }

  const cgClient = createCoinGeckoClient(env);
  const rawCacheKey = `catalog:v1:raw:amt=${cleanAmountUsd.toFixed(2)}`;
  const sharedBaseKey = 'catalog:v1:shared-base';
  let rawBundle = !forceRefresh ? await store.getCachedJson(rawCacheKey) : null;

  if (!rawBundle) {
    const provenance = [];
    let sharedBase = !forceRefresh ? await store.getCachedJson(sharedBaseKey) : null;

    if (!sharedBase) {
      // Step 1: Parallel FX + Batched xStocks/JUP token metadata & CG sparklines
      const [fxData, rwaList] = await Promise.all([
        cgClient.getFxRates({ forceRefresh }),
        cgClient.getXStocksRwaList({ forceRefresh }),
      ]);
      const baseProv = [...(fxData.provenance || []), ...(rwaList.provenance || [])];

      // Step 2: Screen dynamic Safe Pick (with canonical JUP live fallback)
      const safePickCard = await cgClient.getSafePickCandidate({
        amountUsd: 10,
        forceRefresh,
        prefetchedRwaList: rwaList,
      });
      baseProv.push(...(safePickCard.provenance || []));

      const cardTemplates = [
        ...CANONICAL_GIFT_CARDS.slice(0, 4),
        safePickCard,
      ];

      // Step 3: Parallel live detail + Jupiter $amountUsd swap quotes across all 5 cards
      const details = await Promise.all(
        cardTemplates.map((card) =>
          cgClient.getRwaDetailAndTickers(card, {
            amountUsd: cleanAmountUsd,
            forceRefresh,
            prefetched: { fxData, rwaList },
          })
        )
      );
      for (const d of details) {
        provenance.push(...(d.provenance || []));
      }

      // Step 4: Paced OHLCV chart fetches (gentle spacing prevents GeckoTerminal 429 burst limits)
      const charts = [];
      for (let i = 0; i < cardTemplates.length; i++) {
        const card = cardTemplates[i];
        const detail = details[i];
        if (i > 0) await sleep(120);
        const chart = await cgClient.getRwaMarketChart(
          {
            ...card,
            topPoolAddress: detail.topPoolAddress || card.topPoolAddress,
          },
          {
            days: 90,
            forceRefresh,
            prefetchedMarkets: rwaList.marketsByCoinId,
          }
        );
        charts.push(chart);
        baseProv.push(...(chart.provenance || []));
      }

      sharedBase = {
        tier: cgClient.tier,
        fxData,
        rwaList,
        cardTemplates,
        charts,
        provenance: baseProv,
      };
      await store.putCachedJson(sharedBaseKey, sharedBase, CATALOG_CACHE_TTL_SECONDS);

      rawBundle = {
        tier: sharedBase.tier,
        fxData,
        cardTemplates,
        details,
        charts,
        provenance: [...baseProv, ...provenance],
      };
    } else {
      // Reuse cached FX, RWA lists, Safe Pick & 5 OHLCV charts; only refresh amount-specific Jupiter quotes
      const { fxData, rwaList, cardTemplates, charts } = sharedBase;
      const details = await Promise.all(
        cardTemplates.map((card) =>
          cgClient.getRwaDetailAndTickers(card, {
            amountUsd: cleanAmountUsd,
            forceRefresh,
            prefetched: { fxData, rwaList },
          })
        )
      );
      for (const d of details) {
        provenance.push(...(d.provenance || []));
      }
      rawBundle = {
        tier: sharedBase.tier || cgClient.tier,
        fxData,
        cardTemplates,
        details,
        charts,
        provenance: [...(sharedBase.provenance || []), ...provenance],
      };
    }

    await store.putCachedJson(rawCacheKey, rawBundle, CATALOG_CACHE_TTL_SECONDS);
  }

  const { fxData, cardTemplates, details, charts } = rawBundle;
  const provenance = [...(rawBundle.provenance || [])];

  // Step 5: Fair-Price Shield + 1-line deterministic/Analyst insights
  const now = new Date();
  const cards = await Promise.all(
    cardTemplates.map(async (template, idx) => {
      const detail = details[idx];
      const chart = charts[idx];

      const fairPrice = evaluateFairPrice({
        card: template,
        referencePriceUsd: detail.referencePriceUsd,
        executionPriceUsd: detail.executionPriceUsd,
        priceImpactPct: detail.priceImpactPct,
        simulateWeekend: simWeekend,
        now,
      });

      const insight = await cgClient.getAssetInsight(template, {
        metrics: {
          change24hPct: detail.change24hPct,
          liquidityUsd: detail.liquidityUsd,
          diffPct: fairPrice.diffPct,
          dataAvailable: fairPrice.dataAvailable,
          spotGoldPerOzUsd: detail.spotGoldPerOzUsd,
        },
        forceRefresh,
      });
      provenance.push(...(insight.provenance || []));

      // Strip internal provenance from template if present
      const { provenance: _omitProv, ...cleanTemplate } = template;

      return {
        ...cleanTemplate,
        topPoolAddress: detail.topPoolAddress || template.topPoolAddress,
        imageUrl: detail.imageUrl || null,
        priceUsd: detail.priceUsd,
        referencePriceUsd: detail.referencePriceUsd,
        dexPriceUsd: detail.dexPriceUsd,
        executionPriceUsd: fairPrice.executionPriceUsd,
        rawExecutionPriceUsd: detail.executionPriceUsd,
        estimatedTokens: detail.outUiAmount,
        estimatedTokensRaw: detail.outAmountRaw,
        priceImpactPct: detail.priceImpactPct,
        jupiterRoutable: detail.jupiterRoutable,
        routeLabels: detail.routeLabels,
        liquidityUsd: detail.liquidityUsd,
        volume24hUsd: detail.volume24hUsd,
        marketCapUsd: detail.marketCapUsd,
        change24hPct: detail.change24hPct,
        spotGoldPerOzUsd: detail.spotGoldPerOzUsd,
        sparkline: chart.sparkline,
        chart: {
          horizonLabel: chart.horizonLabel,
          actualDays: chart.actualDays,
          oldestClose: chart.oldestClose,
          latestClose: chart.latestClose,
          periodChangePct: chart.periodChangePct,
          then10NowUsd: chart.then10NowUsd,
          storyLine: chart.storyLine,
          source: chart.source,
        },
        fairPrice,
        badgeText: fairPrice.badgeText,
        shortLabel: fairPrice.shortLabel,
        insight: insight.text,
        insightSource: insight.source,
        screening: template.screening || null,
      };
    })
  );

  const baseCatalog = {
    version: SLICEDROP_VERSION,
    tier: rawBundle.tier || cgClient.tier,
    currency: 'USD',
    amountUsd: cleanAmountUsd,
    simulateWeekend: simWeekend,
    fx: {
      rates: fxData.rates,
      live: fxData.live,
      solPriceUsd: fxData.solPriceUsd,
      usdcPriceUsd: fxData.usdcPriceUsd,
      spotGoldPerOzUsd: fxData.spotGoldPerOzUsd,
      currencies: SUPPORTED_CURRENCIES,
    },
    presetAmountsUsd: PRESET_AMOUNTS_USD,
    cards,
    cached: false,
    fetchedAt: now.toISOString(),
    provenance: dedupeProvenance(provenance),
    attribution: COINGECKO_ATTRIBUTION,
  };

  await store.putCachedJson(cacheKey, baseCatalog, CATALOG_CACHE_TTL_SECONDS);

  return decorateForCurrency(baseCatalog, cleanCurrency);
}

/**
 * Resolve a single live gift card by canonical id, symbol, brandName, or mint.
 * Stays strictly within Cloudflare Workers Free Tier subrequest budget (0 warm / 1-3 cold)
 * by reusing cached catalog data or fetching only the single card's reference price + FX
 * instead of rebuilding all 5 cards + 5 OHLCV charts + 5 insights.
 */
export async function getCardById({
  cardId,
  env = {},
  currency = 'USD',
  amountUsd = 10,
  simulateWeekend = false,
  forceRefresh = false,
} = {}) {
  const cleanCurrency = normalizeCurrency(currency);
  const cleanAmountUsd = validateAmountUsd(amountUsd, 10);
  const simWeekend = Boolean(simulateWeekend);
  const normalizedId = normalizeCardId(cardId);
  const canonicalFallback = !normalizedId ? getCanonicalCard(cardId) : null;
  const targetId = normalizedId || canonicalFallback?.id || null;
  const rawSearch = String(cardId || '').trim();
  const store = createGiftStore(env);

  // Fast path: reuse any warm cached catalog (exact amount first, then $10 base) -> 0 external fetches
  if (!forceRefresh) {
    const candidateKeys = [
      `catalog:v1:amt=${cleanAmountUsd.toFixed(2)}:wknd=${simWeekend ? '1' : '0'}`,
      `catalog:v1:amt=10.00:wknd=${simWeekend ? '1' : '0'}`,
      `catalog:v1:amt=10.00:wknd=0`,
    ];
    const seenKeys = new Set();
    for (const key of candidateKeys) {
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const cached = await store.getCachedJson(key);
      if (!cached || !Array.isArray(cached.cards) || cached.cards.length === 0) continue;

      const found =
        cached.cards.find((c) => targetId && c.id === targetId) ||
        cached.cards.find(
          (c) =>
            rawSearch &&
            (c.mint === rawSearch || String(c.symbol || '').toLowerCase() === rawSearch.toLowerCase())
        ) ||
        null;
      if (!found) continue;

      const rates = cached.fx?.rates || {};
      const fairPrice =
        Boolean(cached.simulateWeekend) === simWeekend && found.fairPrice
          ? found.fairPrice
          : evaluateFairPrice({
              card: found,
              referencePriceUsd: found.referencePriceUsd,
              executionPriceUsd: found.rawExecutionPriceUsd ?? found.executionPriceUsd,
              priceImpactPct: found.priceImpactPct ?? 0,
              simulateWeekend: simWeekend,
            });
      const cardMintPrefix = found.mint ? found.mint.slice(0, 8) : '';
      const cardProvenance = (cached.provenance || []).filter(
        (p) =>
          p &&
          p.status === 200 &&
          (!p.endpoint?.includes('outputMint=') || (cardMintPrefix && p.endpoint.includes(cardMintPrefix)))
      );

      return {
        ...found,
        displayCurrency: cleanCurrency,
        formattedGiftAmount: formatCurrency(cleanAmountUsd, cleanCurrency, rates),
        formattedPrice: formatCurrency(found.priceUsd, cleanCurrency, rates),
        fairPrice,
        badgeText: fairPrice.badgeText,
        shortLabel: fairPrice.shortLabel,
        fxRates: rates,
        fxLive: Boolean(cached.fx?.live),
        fetchedAt: cached.fetchedAt,
        provenance: cardProvenance,
        attribution: cached.attribution || COINGECKO_ATTRIBUTION,
      };
    }
  }

  // Cold single-card lightweight path (1-3 subrequests max; never rebuilds 5-card catalog inside /drop)
  const canonical =
    (targetId ? getCanonicalCard(targetId) : null) ||
    getCanonicalCard(rawSearch) ||
    null;
  if (!canonical) return null;

  const cgClient = createCoinGeckoClient(env);
  const now = new Date();
  const fxData = await cgClient.getFxRates({ forceRefresh });
  const provenance = [...(fxData.provenance || [])];

  const simpleRef = canonical.coingeckoId ? fxData.referencePrices?.[canonical.coingeckoId] : null;
  let referencePriceUsd = Number(simpleRef?.usd) > 0 ? Number(simpleRef.usd) : 0;
  let executionPriceUsd = referencePriceUsd;
  let priceImpactPct = 0;
  let change24hPct = simpleRef?.change24hPct ?? null;

  if (referencePriceUsd <= 0) {
    const detail = await cgClient
      .getRwaDetailAndTickers(canonical, {
        amountUsd: cleanAmountUsd,
        forceRefresh,
        prefetched: {
          fxData,
          rwaList: { itemsByMint: {}, itemsByCardId: {}, marketsByCoinId: {}, analystById: {} },
        },
      })
      .catch(() => null);
    if (detail) {
      provenance.push(...(detail.provenance || []));
      referencePriceUsd = Number(detail.referencePriceUsd) || 0;
      executionPriceUsd = Number(detail.executionPriceUsd) || referencePriceUsd;
      priceImpactPct = Number(detail.priceImpactPct) || 0;
      if (detail.change24hPct !== null && detail.change24hPct !== undefined) {
        change24hPct = detail.change24hPct;
      }
    }
  }

  const fairPrice = evaluateFairPrice({
    card: canonical,
    referencePriceUsd,
    executionPriceUsd,
    priceImpactPct,
    simulateWeekend: simWeekend,
    now,
  });

  const priceUsd = fairPrice.executionPriceUsd || executionPriceUsd || referencePriceUsd;
  const rates = fxData.rates || {};

  return {
    ...canonical,
    displayCurrency: cleanCurrency,
    formattedGiftAmount: formatCurrency(cleanAmountUsd, cleanCurrency, rates),
    formattedPrice: formatCurrency(priceUsd, cleanCurrency, rates),
    priceUsd,
    referencePriceUsd,
    dexPriceUsd: executionPriceUsd,
    executionPriceUsd: fairPrice.executionPriceUsd,
    rawExecutionPriceUsd: executionPriceUsd,
    priceImpactPct,
    change24hPct,
    spotGoldPerOzUsd: canonical.id === 'gold' ? fxData.spotGoldPerOzUsd : null,
    fairPrice,
    badgeText: fairPrice.badgeText,
    shortLabel: fairPrice.shortLabel,
    fxRates: rates,
    fxLive: Boolean(fxData.live),
    fetchedAt: now.toISOString(),
    provenance: dedupeProvenance(provenance).filter((p) => p && p.status === 200),
    attribution: COINGECKO_ATTRIBUTION,
  };
}
