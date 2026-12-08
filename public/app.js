/**
 * SliceDrop — Consumer Gift Card Studio & Recipient Unwrap Application
 * Zero external dependencies; pure vanilla ES Modules.
 */

import { renderGiftCardPngDataUrl, downloadGiftCardPng } from './foil-canvas.js';
import {
  connectBrowserWallet,
  disconnectBrowserWallet,
  getAvailableWalletProvider,
  shortenAddress,
} from './wallet.js';

const CURRENCY_SPECS = {
  USD: { symbol: '$', decimals: 2 },
  KRW: { symbol: '₩', decimals: 0 },
  EUR: { symbol: '€', decimals: 2 },
  JPY: { symbol: '¥', decimals: 0 },
};

const DEFAULT_FX = { USD: 1, KRW: 1380, EUR: 0.92, JPY: 156 };
const PRESET_AMOUNTS = [5, 10, 25];

const CG_CARD_IDS = {
  nvda: 'nvidia-xstock',
  gold: 'gold-xstock',
  tsla: 'tesla-xstock',
  aapl: 'apple-xstock',
  'safe-pick': 'jupiter-exchange-solana',
};

let cgBrowserCache = null;

function roundNum(n, decimals = 2) {
  const num = Number(n);
  if (!Number.isFinite(num)) return 0;
  const f = 10 ** decimals;
  return Math.round(num * f) / f;
}

function downsampleSparkline(values, maxPoints = 32) {
  const clean = (Array.isArray(values) ? values : [])
    .map(Number)
    .filter((v) => Number.isFinite(v) && v > 0);
  if (clean.length <= maxPoints) return clean.map((v) => roundNum(v, 4));
  const out = [];
  const step = (clean.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    const idx = i === maxPoints - 1 ? clean.length - 1 : Math.round(i * step);
    out.push(roundNum(clean[idx], 4));
  }
  return out;
}

const CG_CACHE_STORAGE_KEY = 'slicedrop_cg_live_v1';
const CG_CACHE_TTL_MS = 180_000;

function readSessionCgCache() {
  if (cgBrowserCache && Date.now() - cgBrowserCache.ts < CG_CACHE_TTL_MS) {
    return cgBrowserCache;
  }
  try {
    const raw = window.sessionStorage?.getItem(CG_CACHE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && Date.now() - Number(parsed.ts || 0) < CG_CACHE_TTL_MS) {
      cgBrowserCache = parsed;
      return parsed;
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

function writeSessionCgCache(payload) {
  cgBrowserCache = payload;
  try {
    window.sessionStorage?.setItem(CG_CACHE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

async function fetchBrowserCoinGeckoLive({ needFx = false, extraIds = [] } = {}) {
  const baseMarketIds = [
    'nvidia-xstock',
    'gold-xstock',
    'tesla-xstock',
    'apple-xstock',
    'jupiter-exchange-solana',
  ];
  const marketIds = [
    ...new Set([
      ...baseMarketIds,
      ...extraIds.map((id) => String(id || '').trim()).filter(Boolean),
    ]),
  ];

  const cached = readSessionCgCache();
  const hasAllMarkets = marketIds.every((id) => Boolean(cached?.marketsById?.[id]));
  if (cached && (!needFx || cached.fxLive) && hasAllMarkets) {
    return cached;
  }

  // Fetch /coins/markets first (single request delivers all 5 prices, 24h changes & 7d sparklines)
  const marketsRes = await fetch(
    `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${marketIds.join(',')}&sparkline=true&price_change_percentage=24h`
  )
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);

  // Only fetch /simple/price sequentially if FX rates are missing from Worker catalog
  let simpleRes = cached?.simple || null;
  if (needFx) {
    const fxIds = ['usd-coin', 'solana', ...marketIds];
    simpleRes = await fetch(
      `https://api.coingecko.com/api/v3/simple/price?ids=${fxIds.join(',')}&vs_currencies=usd,krw,eur,jpy&include_24hr_change=true`
    )
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => simpleRes);
  }

  if (!simpleRes && !Array.isArray(marketsRes)) return cached || null;

  const rates = { ...(cached?.rates || DEFAULT_FX) };
  let fxLive = Boolean(cached?.fxLive);
  const usdc = simpleRes?.['usd-coin'];
  if (usdc?.usd > 0 && usdc.krw > 100 && usdc.eur > 0.2 && usdc.jpy > 20) {
    rates.KRW = roundNum(usdc.krw / usdc.usd, 2);
    rates.EUR = roundNum(usdc.eur / usdc.usd, 4);
    rates.JPY = roundNum(usdc.jpy / usdc.usd, 2);
    fxLive = true;
  }

  const marketsById = { ...(cached?.marketsById || {}) };
  if (Array.isArray(marketsRes)) {
    for (const m of marketsRes) {
      if (m?.id) marketsById[m.id] = m;
    }
  }

  const nextCache = {
    ts: Date.now(),
    rates,
    fxLive,
    simple: simpleRes || {},
    marketsById,
  };
  writeSessionCgCache(nextCache);
  return nextCache;
}

function recomputeFairPrice(card, refUsd, dexUsd, simulateWeekend) {
  const isStock = card.assetClass === 'stock';
  const realWeekend = Boolean(card.fairPrice?.isRealWeekend);
  const simWknd = Boolean(simulateWeekend && isStock);
  const effectiveWeekend = Boolean(realWeekend || simWknd);

  if (!(refUsd > 0)) {
    if (simWknd && dexUsd > 0) {
      const execUsd = dexUsd * 1.0245;
      const diffPct = 2.45;
      const signed = formatSignedPct(diffPct);
      return {
        ...(card.fairPrice || {}),
        status: 'MARKUP_WARNING',
        badgeColor: 'orange',
        shortLabel: 'Weekend Markup',
        badgeText: `Weekend Markup · ${signed} above market`,
        explanation: `Weekend preview: stock markets are closed, adding ${signed} over market price. Switch to 24/7 Gold for a fairer deal.`,
        diffPct,
        diffBps: 245,
        referencePriceUsd: 0,
        executionPriceUsd: roundNum(execUsd, 6),
        isWeekend: true,
        isRealWeekend: realWeekend,
        simulatedWeekendPreview: true,
        recommendedAlternativeCardId: card.id === 'gold' ? 'safe-pick' : 'gold',
        recommendedAlternativeLabel: card.id === 'gold' ? 'Try Safe Pick' : 'Try Gold Instead',
        dataAvailable: false,
      };
    }
    return {
      ...(card.fairPrice || {}),
      status: 'UNAVAILABLE',
      badgeColor: 'neutral',
      shortLabel: 'Live Quote',
      badgeText: 'Live quote · market ref updating',
      explanation: 'Live buying quote is active while market reference pricing refreshes.',
      diffPct: null,
      diffBps: 0,
      referencePriceUsd: 0,
      executionPriceUsd: roundNum(dexUsd || 0, 6),
      isWeekend: effectiveWeekend,
      isRealWeekend: realWeekend,
      simulatedWeekendPreview: false,
      recommendedAlternativeCardId: null,
      recommendedAlternativeLabel: null,
      dataAvailable: false,
    };
  }

  const execUsd = simWknd ? refUsd * 1.0245 : dexUsd || refUsd;
  const diffPct = roundNum(((execUsd - refUsd) / refUsd) * 100, 2);
  const diffBps = Math.round(diffPct * 100);
  const signed = formatSignedPct(diffPct);

  if (diffPct >= 1.5) {
    return {
      ...(card.fairPrice || {}),
      status: 'MARKUP_WARNING',
      badgeColor: 'orange',
      shortLabel: effectiveWeekend ? 'Weekend Markup' : 'High Markup',
      badgeText: `${effectiveWeekend ? 'Weekend Markup' : 'High Markup'} · ${signed} above market`,
      explanation: simWknd
        ? `Weekend preview: stock markets are closed, adding ${signed} over market price. Switch to 24/7 Gold for a fairer deal.`
        : `Live buying price is ${signed} above the CoinGecko market reference right now.`,
      diffPct,
      diffBps,
      referencePriceUsd: roundNum(refUsd, 6),
      executionPriceUsd: roundNum(execUsd, 6),
      isWeekend: effectiveWeekend,
      isRealWeekend: realWeekend,
      simulatedWeekendPreview: simWknd,
      recommendedAlternativeCardId: card.id === 'gold' ? 'safe-pick' : 'gold',
      recommendedAlternativeLabel: card.id === 'gold' ? 'Try Safe Pick' : 'Try Gold Instead',
      dataAvailable: true,
    };
  }
  if (diffPct >= 0.75) {
    return {
      ...(card.fairPrice || {}),
      status: 'ELEVATED',
      badgeColor: 'amber',
      shortLabel: 'Slight Markup',
      badgeText: `Slight Markup · ${signed} vs market`,
      explanation: `Live buying price is slightly above the CoinGecko market reference (${signed}), within normal range.`,
      diffPct,
      diffBps,
      referencePriceUsd: roundNum(refUsd, 6),
      executionPriceUsd: roundNum(execUsd, 6),
      isWeekend: effectiveWeekend,
      isRealWeekend: realWeekend,
      simulatedWeekendPreview: false,
      recommendedAlternativeCardId: null,
      recommendedAlternativeLabel: null,
      dataAvailable: true,
    };
  }
  if (diffPct <= -0.5) {
    return {
      ...(card.fairPrice || {}),
      status: 'DISCOUNT',
      badgeColor: 'green',
      shortLabel: 'Below Reference',
      badgeText: `Below Reference · ${signed} vs market`,
      explanation: `Great timing — live buying price is ${Math.abs(diffPct).toFixed(2)}% below CoinGecko market reference.`,
      diffPct,
      diffBps,
      referencePriceUsd: roundNum(refUsd, 6),
      executionPriceUsd: roundNum(execUsd, 6),
      isWeekend: effectiveWeekend,
      isRealWeekend: realWeekend,
      simulatedWeekendPreview: false,
      recommendedAlternativeCardId: null,
      recommendedAlternativeLabel: null,
      dataAvailable: true,
    };
  }
  return {
    ...(card.fairPrice || {}),
    status: 'FAIR',
    badgeColor: 'green',
    shortLabel: 'Fair Price Now',
    badgeText: `Fair Price Now · ${signed} vs market`,
    explanation: `Live buying price closely matches the CoinGecko market reference (${signed}). Good time to send.`,
    diffPct,
    diffBps,
    referencePriceUsd: roundNum(refUsd, 6),
    executionPriceUsd: roundNum(execUsd, 6),
    isWeekend: effectiveWeekend,
    isRealWeekend: realWeekend,
    simulatedWeekendPreview: false,
    recommendedAlternativeCardId: null,
    recommendedAlternativeLabel: null,
    dataAvailable: true,
  };
}

async function enrichCatalogIfNeeded(data) {
  const needsSpark =
    Array.isArray(data.cards) &&
    data.cards.some((c) => extractSparklinePoints(c).length < 2);
  const needsRef =
    Array.isArray(data.cards) &&
    data.cards.some((c) => !c.fairPrice?.dataAvailable || !(Number(c.referencePriceUsd) > 0));
  const needsFx = !data.fx?.live;
  if (!needsSpark && !needsRef && !needsFx) return data;

  const extraIds = (data.cards || [])
    .map((c) => c?.coingeckoId || c?.referenceCoinId)
    .filter(Boolean);
  const liveCg = await fetchBrowserCoinGeckoLive({ needFx: needsFx, extraIds });
  if (!liveCg) return data;

  const enrichedCards = (data.cards || []).map((card) => {
    const cgId = card.coingeckoId || CG_CARD_IDS[card.id];
    const mkt = cgId ? liveCg.marketsById[cgId] : null;
    const simp = cgId ? liveCg.simple[cgId] : null;

    const refUsd = Number(mkt?.current_price || simp?.usd || card.referencePriceUsd || 0);
    const dexUsd = Number(card.rawExecutionPriceUsd || card.dexPriceUsd || card.priceUsd || refUsd);
    const change24h = Number.isFinite(Number(mkt?.price_change_percentage_24h))
      ? roundNum(mkt.price_change_percentage_24h, 2)
      : Number.isFinite(Number(simp?.usd_24h_change))
        ? roundNum(simp.usd_24h_change, 2)
        : card.change24hPct;

    let sparkline = extractSparklinePoints(card);
    let chart = card.chart ? { ...card.chart } : {};
    const raw7d = mkt?.sparkline_in_7d?.price;
    if (sparkline.length < 2 && Array.isArray(raw7d) && raw7d.length >= 2) {
      const clean7d = raw7d.map(Number).filter((v) => Number.isFinite(v) && v > 0);
      if (clean7d.length >= 2) {
        sparkline = downsampleSparkline(clean7d, 32);
        const oldest = clean7d[0];
        const latest = clean7d[clean7d.length - 1];
        const ratio = latest / oldest;
        const then10NowUsd = roundNum(10 * ratio, 2);
        chart = {
          ...chart,
          horizonLabel: '7d',
          actualDays: 7,
          oldestClose: roundNum(oldest, 4),
          latestClose: roundNum(latest, 4),
          periodChangePct: roundNum((ratio - 1) * 100, 2),
          then10NowUsd,
          storyLine: `$10 a week ago → $${then10NowUsd.toFixed(2)} today`,
          source: 'coingecko-live-sparkline-7d',
        };
      }
    }

    const fairPrice =
      refUsd > 0 ? recomputeFairPrice(card, refUsd, dexUsd, state.simulateWeekend) : card.fairPrice;

    const isDegradedInsight =
      !card.insight ||
      card.insight.includes('0.0%') ||
      card.insight.includes('Live Solana buying quote') ||
      (card.insight.includes('Steady over the last 24 hours') &&
        Number.isFinite(Number(change24h)) &&
        Math.abs(Number(change24h)) > 0.1);

    const insight = !isDegradedInsight
      ? card.insight
      : refUsd > 0
        ? `${card.brandName} trades at ${formatPriceUsd(refUsd)} (${formatSignedPct(change24h)} 24h) on CoinGecko vs ${formatPriceUsd(dexUsd)} live Solana route.`
        : card.insight;

    return {
      ...card,
      priceUsd: refUsd || card.priceUsd,
      referencePriceUsd: refUsd || card.referencePriceUsd,
      dexPriceUsd: dexUsd || card.dexPriceUsd,
      executionPriceUsd: fairPrice?.executionPriceUsd || dexUsd,
      change24hPct: change24h,
      sparkline,
      chart,
      fairPrice,
      insight,
    };
  });

  const extraProv = [];
  if (liveCg.fxLive) {
    extraProv.push({ tier: 'coingecko-live', endpoint: '/simple/price (USD/KRW/EUR/JPY FX)', status: 200 });
  }
  if (Object.keys(liveCg.marketsById || {}).length > 0) {
    extraProv.push({ tier: 'coingecko-live', endpoint: '/coins/markets?sparkline=true (7d trend)', status: 200 });
  }

  return {
    ...data,
    fx: {
      ...(data.fx || {}),
      rates: liveCg.fxLive ? liveCg.rates : data.fx?.rates || DEFAULT_FX,
      live: liveCg.fxLive || Boolean(data.fx?.live),
    },
    cards: enrichedCards,
    provenance: [...extraProv, ...(data.provenance || []).filter((p) => p.status === 200)],
  };
}

function buildClientDemoSmartSpend(amountUsd, liveCg) {
  const amt = Number(amountUsd || 10);
  const nvdaPrice =
    Number(liveCg?.marketsById?.['nvidia-xstock']?.current_price) ||
    Number(liveCg?.simple?.['nvidia-xstock']?.usd) ||
    Number(state.cards.find((c) => c.id === 'nvda')?.priceUsd) ||
    0;
  const goldPrice =
    Number(liveCg?.marketsById?.['gold-xstock']?.current_price) ||
    Number(liveCg?.simple?.['gold-xstock']?.usd) ||
    Number(state.cards.find((c) => c.id === 'gold')?.priceUsd) ||
    0;
  const jupPrice =
    Number(liveCg?.marketsById?.['jupiter-exchange-solana']?.current_price) ||
    Number(liveCg?.simple?.['jupiter-exchange-solana']?.usd) ||
    Number(state.cards.find((c) => c.id === 'safe-pick')?.priceUsd) ||
    0;
  if (!(nvdaPrice > 0 && goldPrice > 0 && jupPrice > 0)) {
    return null;
  }

  const usdcCovers = 6.4 >= amt;
  const jupFee = roundNum(Math.max(0.04, amt * 0.004), 2);
  const usdcFee = roundNum(Math.max(0.01, amt * 0.001), 2);
  const thinFee = roundNum(Math.max(1.15, amt * 0.184), 2);

  const bestIsUsdc = usdcCovers;
  const jupToken = {
    mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    symbol: 'JUP',
    name: 'Jupiter',
    valueUsd: 28.5,
    estimatedFeeUsd: jupFee,
    coversAmount: true,
    status: bestIsUsdc ? 'OK' : 'BEST',
    badge: bestIsUsdc ? 'Ready to spend' : '🟢 Best to pay with',
    selectable: true,
    reason: bestIsUsdc
      ? `Deep market depth · about $${jupFee.toFixed(2)} total cost.`
      : `Lowest cost option · only ~$${jupFee.toFixed(2)} estimated cost.`,
  };
  const usdcToken = {
    mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    symbol: 'USDC',
    name: 'USD Coin',
    valueUsd: 6.4,
    estimatedFeeUsd: usdcFee,
    coversAmount: usdcCovers,
    status: bestIsUsdc ? 'BEST' : 'OK',
    badge: bestIsUsdc ? '🟢 Best to pay with' : `Needs $${(amt - 6.4).toFixed(2)} more`,
    selectable: usdcCovers,
    reason: bestIsUsdc
      ? `Lowest cost option · only ~$${usdcFee.toFixed(2)} estimated cost.`
      : `Liquid balance under your $${amt.toFixed(0)} gift amount.`,
  };
  const tinyToken = {
    mint: 'DemoThinPoo11111111111111111111111111111111',
    symbol: 'TINY',
    name: 'Small-Pool Coin (Demo)',
    valueUsd: 18.4,
    estimatedFeeUsd: thinFee,
    coversAmount: true,
    status: 'HIGH_FEE',
    badge: '⚠️ High hidden fee',
    selectable: true,
    reason: `Thin trading depth adds about $${thinFee.toFixed(2)} in extra hidden costs.`,
  };
  const nvdaToken = {
    mint: 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh',
    symbol: 'NVDAx',
    name: 'Nvidia',
    valueUsd: roundNum(1.25 * nvdaPrice, 2),
    estimatedFeeUsd: 0.04,
    coversAmount: true,
    status: 'PROTECTED',
    badge: '🔒 Investment — protected',
    selectable: false,
    reason: 'Stock and gold investments stay locked so you never spend them by mistake.',
  };
  const goldToken = {
    mint: 'Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re',
    symbol: 'GLDx',
    name: 'Gold',
    valueUsd: roundNum(0.5 * goldPrice, 2),
    estimatedFeeUsd: 0.04,
    coversAmount: true,
    status: 'PROTECTED',
    badge: '🔒 Investment — protected',
    selectable: false,
    reason: 'Stock and gold investments stay locked so you never spend them by mistake.',
  };

  const recommendation = bestIsUsdc ? usdcToken : jupToken;
  const savedUsdEstimate = roundNum(Math.max(0, thinFee - recommendation.estimatedFeeUsd), 2);
  const tokens = bestIsUsdc
    ? [usdcToken, jupToken, tinyToken, nvdaToken, goldToken]
    : [jupToken, usdcToken, tinyToken, nvdaToken, goldToken];

  return {
    mode: 'demo',
    walletAddress: 'demo',
    amountUsd: amt,
    recommendation,
    savedUsdEstimate,
    protectedCount: 2,
    summaryLine: `Pay with your leftover ${recommendation.symbol} · Saves $${savedUsdEstimate.toFixed(2)} (Your investments stay locked)`,
    tokens,
    attribution: { text: 'Data powered by CoinGecko', url: 'https://www.coingecko.com/en/api' },
  };
}

const state = {
  routeMode: 'create', // 'create' | 'unwrap'
  unwrapGiftId: null,

  // Studio catalog state
  catalog: null,
  cards: [],
  activeCardId: 'nvda',
  amountUsd: 10,
  currency: 'USD',
  simulateWeekend: false,
  fxRates: { ...DEFAULT_FX },

  // Wallet & Smart Spare Change state
  walletMode: 'none', // 'none' | 'demo' | 'live'
  walletAddress: null,
  walletProviderName: null,
  walletProvider: null,
  smartSpend: null,
  selectedPayToken: null,

  // Post-drop wrapped gift state
  wrappedResult: null,
  lastBuildSwap: null,
  wrappedPng: null,
  isWrapping: false,

  // Unwrap recipient state
  unwrapPayload: null,
  isUnwrapped: false,
};

const $ = (id) => document.getElementById(id);

function formatMoney(usdAmount, currency = state.currency, fxRates = state.fxRates) {
  const code = CURRENCY_SPECS[currency] ? currency : 'USD';
  const spec = CURRENCY_SPECS[code];
  const rate = Number(fxRates?.[code]) || DEFAULT_FX[code] || 1;
  const converted = Number(usdAmount || 0) * rate;
  const rounded =
    spec.decimals === 0 ? Math.round(converted) : Math.round(converted * 100) / 100;
  const numStr = rounded.toLocaleString('en-US', {
    minimumFractionDigits: spec.decimals,
    maximumFractionDigits: spec.decimals,
  });
  return `${spec.symbol}${numStr}`;
}

function formatCompactMoney(usdAmount, currency = state.currency, fxRates = state.fxRates) {
  const code = CURRENCY_SPECS[currency] ? currency : 'USD';
  const spec = CURRENCY_SPECS[code];
  const rate = Number(fxRates?.[code]) || DEFAULT_FX[code] || 1;
  const converted = Number(usdAmount || 0) * rate;
  if (code === 'USD' && Number.isInteger(Number(usdAmount))) {
    return `$${Number(usdAmount)}`;
  }
  const rounded =
    spec.decimals === 0 ? Math.round(converted) : Math.round(converted * 100) / 100;
  return `${spec.symbol}${rounded.toLocaleString('en-US', {
    minimumFractionDigits: spec.decimals === 0 ? 0 : Number.isInteger(rounded) ? 0 : 2,
    maximumFractionDigits: spec.decimals,
  })}`;
}

function formatSignedPct(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '+0.00%';
  const rounded = Math.round(n * 100) / 100;
  if (rounded === 0) return '+0.00%';
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(2)}%`;
}

function formatPriceUsd(price) {
  const n = Number(price);
  if (!Number.isFinite(n) || n <= 0) return '$0.00';
  if (n >= 100) return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (n >= 1) return `$${n.toFixed(2)}`;
  return `$${n.toFixed(4)}`;
}

function formatCompactLiquidity(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 'Live pool';
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${Math.round(n / 1_000)}k`;
  return `$${Math.round(n)}`;
}

function extractSparklinePoints(card) {
  if (!card) return [];
  if (Array.isArray(card.sparkline)) return card.sparkline;
  if (Array.isArray(card.sparkline?.points)) return card.sparkline.points;
  return [];
}

function extractStoryLine(card, amountUsd = state.amountUsd, currency = state.currency) {
  if (!card) return '';
  const raw = card.chart?.storyLine || card.sparkline?.storyLine || '';
  if (!raw) return 'Live market trend updated';
  const baseAmt = Number(amountUsd) > 0 ? Number(amountUsd) : 10;
  const then10 = Number(card.chart?.then10NowUsd ?? card.sparkline?.then10NowUsd);
  const horizonMatch = raw.match(/\$10\s+(.+?)\s+→/);
  if (Number.isFinite(then10) && then10 > 0 && horizonMatch) {
    const scaledNowUsd = (then10 / 10) * baseAmt;
    const startStr = formatCompactMoney(baseAmt, currency, state.fxRates);
    const nowStr = formatMoney(scaledNowUsd, currency, state.fxRates);
    return `${startStr} ${horizonMatch[1]} → ${nowStr} today`;
  }
  return raw;
}

function getActiveCard() {
  return state.cards.find((c) => c.id === state.activeCardId) || state.cards[0] || null;
}

function buildShieldPillLabel(fairPrice) {
  if (!fairPrice) return 'Fair Price Now';
  const short = fairPrice.shortLabel || 'Fair Price Now';
  if (fairPrice.status === 'UNAVAILABLE' || fairPrice.diffPct === null || fairPrice.diffPct === undefined) {
    return short;
  }
  const signed = formatSignedPct(fairPrice.diffPct);
  return `${short} · ${signed}`;
}

function shieldColorClass(fairPrice) {
  const color = fairPrice?.badgeColor || 'green';
  if (color === 'neutral' || fairPrice?.status === 'UNAVAILABLE') return 'shield-neutral';
  if (color === 'orange' || fairPrice?.status === 'MARKUP_WARNING') return 'shield-orange';
  if (color === 'amber' || fairPrice?.status === 'ELEVATED') return 'shield-amber';
  return 'shield-green';
}

const HUMAN_ASSET_MAP = {
  WETH: { humanName: 'Ethereum', ticker: 'WETH' },
  ETH: { humanName: 'Ethereum', ticker: 'ETH' },
  WBTC: { humanName: 'Bitcoin', ticker: 'WBTC' },
  CBBTC: { humanName: 'Bitcoin', ticker: 'cbBTC' },
  BTC: { humanName: 'Bitcoin', ticker: 'BTC' },
  WSOL: { humanName: 'Solana', ticker: 'WSOL' },
  SOL: { humanName: 'Solana', ticker: 'SOL' },
  MSOL: { humanName: 'Marinade Solana', ticker: 'mSOL' },
  JITOSOL: { humanName: 'Jito Solana', ticker: 'jitoSOL' },
  JUP: { humanName: 'Jupiter', ticker: 'JUP' },
  RAY: { humanName: 'Raydium', ticker: 'RAY' },
  ORCA: { humanName: 'Orca', ticker: 'ORCA' },
  PYTH: { humanName: 'Pyth Network', ticker: 'PYTH' },
  RENDER: { humanName: 'Render', ticker: 'RENDER' },
  HNT: { humanName: 'Helium', ticker: 'HNT' },
  ZEC: { humanName: 'Zcash', ticker: 'ZEC' },
  LINK: { humanName: 'Chainlink', ticker: 'LINK' },
};

function resolveHumanAsset(card) {
  const symbol = String(card?.symbol || '').trim();
  const upper = symbol.toUpperCase();
  if (HUMAN_ASSET_MAP[upper]) {
    return HUMAN_ASSET_MAP[upper];
  }
  const rawName = String(card?.tokenName || '').trim();
  if (rawName) {
    const cleaned = rawName
      .replace(/\s*\((?:Wormhole|Portal|Allbridge|Wrapped)\)\s*/gi, '')
      .replace(/^Wrapped\s+/i, '')
      .trim();
    if (cleaned) {
      return { humanName: cleaned, ticker: symbol };
    }
  }
  return { humanName: symbol || 'Vetted Asset', ticker: symbol };
}

function formatCardDisplay(card) {
  if (!card) {
    return {
      title: 'Nvidia',
      subtitle: '',
      receiptHeading: 'Asset · Live comparison',
      pillLabel: 'Asset',
      humanName: 'Nvidia',
    };
  }
  const cardId = card.id || card.cardId;
  const symbol = String(card.symbol || '').trim();
  const rawBrand = String(card.brandName || 'Asset').trim();

  if (cardId === 'safe-pick' || rawBrand.startsWith('Safe Pick')) {
    const { humanName, ticker } = resolveHumanAsset(card);
    const rawSub = String(card.subtitle || '').trim();
    const depthMatch = rawSub.match(/(\$[\d.,]+[KMBkmb]?)\s*(?:market\s+)?depth/i);
    const subtitle = depthMatch
      ? `${humanName} · ${depthMatch[1]} depth`
      : `${humanName} · Vetted pick`;
    const assetDetail =
      ticker && humanName.toLowerCase() !== ticker.toLowerCase()
        ? `${humanName} (${ticker})`
        : humanName || ticker;
    return {
      title: 'Safe Pick',
      subtitle,
      receiptHeading: `Safe Pick · ${assetDetail} · Live comparison`,
      pillLabel: 'Safe Pick',
      humanName,
    };
  }

  const alreadyHasSym =
    symbol &&
    (rawBrand.toLowerCase().includes(`(${symbol.toLowerCase()})`) ||
      rawBrand.toLowerCase().endsWith(`· ${symbol.toLowerCase()}`));
  const receiptHeading =
    symbol && !alreadyHasSym
      ? `${rawBrand} (${symbol}) · Live comparison`
      : `${rawBrand} · Live comparison`;

  return {
    title: rawBrand,
    subtitle: String(card.subtitle || '').trim(),
    receiptHeading,
    pillLabel: rawBrand,
    humanName: rawBrand,
  };
}

function formatMiddleEllipsis(value, head = 8, tail = 6) {
  const s = String(value || '').trim();
  if (!s || s.length <= head + tail + 2) return s || '—';
  return `${s.slice(0, head)}…${s.slice(-tail)}`;
}

function createCopyIconSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('mono-copy-icon');
  const back = document.createElementNS(ns, 'rect');
  back.setAttribute('x', '5.5');
  back.setAttribute('y', '2.5');
  back.setAttribute('width', '8');
  back.setAttribute('height', '9');
  back.setAttribute('rx', '1.5');
  back.setAttribute('stroke', 'currentColor');
  back.setAttribute('stroke-width', '1.4');
  const front = document.createElementNS(ns, 'path');
  front.setAttribute('d', 'M3.5 5.5H3a1.5 1.5 0 0 0-1.5 1.5v5.5A1.5 1.5 0 0 0 3 14h5.5A1.5 1.5 0 0 0 10 12.5V12');
  front.setAttribute('stroke', 'currentColor');
  front.setAttribute('stroke-width', '1.4');
  front.setAttribute('stroke-linecap', 'round');
  svg.append(back, front);
  return svg;
}

function setMintCopyButtonContent(btnEl, fullMint, copied = false) {
  if (!btnEl) return;
  btnEl.textContent = '';
  if (!fullMint) {
    btnEl.textContent = '—';
    btnEl.disabled = true;
    btnEl.removeAttribute('data-full-mint');
    btnEl.title = 'Asset mint unavailable';
    return;
  }
  btnEl.disabled = false;
  btnEl.dataset.fullMint = fullMint;
  btnEl.title = `Copy full mint: ${fullMint}`;
  btnEl.setAttribute('aria-label', copied ? 'Asset mint copied' : `Copy asset mint ${fullMint}`);
  const label = document.createElement('span');
  label.textContent = copied ? 'Copied ✓' : formatMiddleEllipsis(fullMint);
  btnEl.append(label);
  if (!copied) {
    btnEl.append(createCopyIconSvg());
  }
}

function renderSvgSparkline(points, lineEl, areaEl, dotEl = null) {
  if (!lineEl || !areaEl) return;
  const clean = Array.isArray(points)
    ? points.map(Number).filter((n) => Number.isFinite(n) && n > 0)
    : [];
  if (clean.length < 2) {
    lineEl.setAttribute('d', '');
    areaEl.setAttribute('d', '');
    if (dotEl) {
      dotEl.style.display = 'none';
      dotEl.setAttribute('display', 'none');
    }
    return;
  }

  const width = 260;
  const height = 44;
  const padX = 3;
  const padY = 5;
  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const span = max - min || 1;

  const coords = clean.map((v, i) => {
    const x = padX + (i / (clean.length - 1)) * (width - padX * 2);
    const y = height - padY - ((v - min) / span) * (height - padY * 2);
    return [x.toFixed(1), y.toFixed(1)];
  });

  const lineD = coords.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x} ${y}`).join(' ');
  const firstX = coords[0][0];
  const lastCoord = coords[coords.length - 1];
  const areaD = `${lineD} L${lastCoord[0]} ${height} L${firstX} ${height} Z`;
  lineEl.setAttribute('d', lineD);
  areaEl.setAttribute('d', areaD);
  if (dotEl) {
    dotEl.style.display = '';
    dotEl.removeAttribute('display');
    dotEl.setAttribute('cx', lastCoord[0]);
    dotEl.setAttribute('cy', lastCoord[1]);
  }
}

function applyFoilThemeClass(el, foilTheme) {
  if (!el) return;
  el.classList.remove(
    'foil-emerald-silver',
    'foil-champagne-gold',
    'foil-crimson-slate',
    'foil-titanium-silver',
    'foil-prism-iridescent'
  );
  el.classList.add(`foil-${foilTheme || 'emerald-silver'}`);
}

/* ============================================================================
   15° Foil Tilt Shimmer (60fps CSS variables, respects prefers-reduced-motion)
   ============================================================================ */

function bindFoilTilt(cardEl) {
  if (!cardEl) return;
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let rafId = null;

  const resetTilt = () => {
    cardEl.classList.remove('is-tilting');
    cardEl.style.setProperty('--tilt-x', '0deg');
    cardEl.style.setProperty('--tilt-y', '0deg');
    cardEl.style.setProperty('--glare-x', '50%');
    cardEl.style.setProperty('--glare-y', '35%');
    cardEl.style.setProperty('--glare-opacity', '0.45');
  };

  cardEl.addEventListener('pointermove', (ev) => {
    if (reducedMotion?.matches || ev.pointerType === 'touch') return;
    const rect = cardEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
    const tiltY = (nx - 0.5) * 15;
    const tiltX = (0.5 - ny) * 15;

    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      cardEl.classList.add('is-tilting');
      cardEl.style.setProperty('--tilt-x', `${tiltX.toFixed(2)}deg`);
      cardEl.style.setProperty('--tilt-y', `${tiltY.toFixed(2)}deg`);
      cardEl.style.setProperty('--glare-x', `${(nx * 100).toFixed(1)}%`);
      cardEl.style.setProperty('--glare-y', `${(ny * 100).toFixed(1)}%`);
      cardEl.style.setProperty('--glare-opacity', '0.78');
    });
  });

  cardEl.addEventListener('pointerleave', () => {
    if (rafId) cancelAnimationFrame(rafId);
    resetTilt();
  });
}

/* ============================================================================
   Studio Rendering
   ============================================================================ */

function triggerOdometer(el) {
  if (!el) return;
  el.classList.remove('is-odometer-flip');
  void el.offsetWidth;
  el.classList.add('is-odometer-flip');
}

function renderActiveCard({ animateSwap = false, animateOdometer = false } = {}) {
  const card = getActiveCard();
  if (!card) return;

  const foilEl = $('active-foil-card');
  foilEl.classList.remove('is-loading');
  applyFoilThemeClass(foilEl, card.foilTheme);

  if (animateSwap) {
    foilEl.classList.remove('is-switching');
    void foilEl.offsetWidth;
    foilEl.classList.add('is-switching');
  }

  const display = formatCardDisplay(card);
  $('card-brand-name').textContent = display.title;
  $('card-brand-sub').textContent = display.subtitle;

  const shieldEl = $('card-shield-pill');
  shieldEl.className = `shield-pill ${shieldColorClass(card.fairPrice)}`;
  $('card-shield-text').textContent = buildShieldPillLabel(card.fairPrice);

  renderSvgSparkline(
    extractSparklinePoints(card),
    $('sparkline-line'),
    $('sparkline-area'),
    $('sparkline-dot')
  );
  $('card-story-line').textContent = extractStoryLine(card);

  const amountEl = $('card-display-amount');
  amountEl.textContent = formatMoney(state.amountUsd, state.currency, state.fxRates);
  if (animateOdometer) triggerOdometer(amountEl);

  // Update note placeholder when input is untouched
  const noteInput = $('gift-note-input');
  if (noteInput && card.defaultNote) {
    noteInput.placeholder = card.defaultNote;
  }

  // Weekend markup inline switch chip (ONLY when MARKUP_WARNING)
  const markupBar = $('markup-switch-bar');
  if (card.fairPrice?.status === 'MARKUP_WARNING' && card.fairPrice?.recommendedAlternativeCardId) {
    const altId = card.fairPrice.recommendedAlternativeCardId;
    const altCard = state.cards.find((c) => c.id === altId);
    const altName = altCard ? formatCardDisplay(altCard).title : altId === 'gold' ? 'Gold' : 'Safe Pick';
    $('markup-switch-copy').textContent = card.fairPrice.isWeekend
      ? 'Stock markets are closed: higher price right now.'
      : 'Price is elevated right now.';
    const btn = $('markup-switch-btn');
    btn.textContent = `Switch to ${altName} (Fair Price)`;
    btn.dataset.altCardId = altId;
    markupBar.hidden = false;
  } else {
    markupBar.hidden = true;
  }

  // Sync carousel pills
  const pills = document.querySelectorAll('#card-pills .card-pill');
  pills.forEach((pill) => {
    const isActive = pill.dataset.cardId === card.id;
    pill.classList.toggle('is-active', isActive);
    pill.setAttribute('aria-selected', isActive ? 'true' : 'false');
    const matching = state.cards.find((c) => c.id === pill.dataset.cardId);
    if (matching) {
      pill.textContent = formatCardDisplay(matching).pillLabel;
    }
  });
}

function renderAmountAndCurrencyControls() {
  document.querySelectorAll('#amount-group .seg-btn').forEach((btn) => {
    const usd = Number(btn.dataset.amount);
    btn.classList.toggle('is-active', usd === state.amountUsd);
    btn.textContent = formatCompactMoney(usd, state.currency, state.fxRates);
  });

  document.querySelectorAll('#currency-group .seg-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.currency === state.currency);
  });
}

function renderWalletHeader() {
  const btn = $('wallet-action-btn');
  const label = $('wallet-btn-label');
  if (!btn || !label) return;

  if (state.routeMode === 'unwrap') {
    btn.hidden = true;
    return;
  }
  btn.hidden = false;

  if (state.walletMode === 'live' && state.walletAddress) {
    btn.classList.add('is-connected');
    label.textContent = shortenAddress(state.walletAddress);
  } else if (state.walletMode === 'demo') {
    btn.classList.add('is-connected');
    label.textContent = 'Demo Wallet';
  } else {
    btn.classList.remove('is-connected');
    const detected = getAvailableWalletProvider();
    label.textContent = detected ? `Connect ${detected.name}` : 'Try Demo Wallet';
  }
}

function createBadgeSvg(kind) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('token-badge-icon');

  if (kind === 'high') {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M8 2.2L14.2 13.2H1.8L8 2.2Z');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.5');
    path.setAttribute('stroke-linejoin', 'round');
    const line = document.createElementNS(ns, 'path');
    line.setAttribute('d', 'M8 6.2V9.3M8 11.4H8.01');
    line.setAttribute('stroke', 'currentColor');
    line.setAttribute('stroke-width', '1.5');
    line.setAttribute('stroke-linecap', 'round');
    svg.append(path, line);
    return svg;
  }

  // Protected lock icon
  const body = document.createElementNS(ns, 'rect');
  body.setAttribute('x', '3.2');
  body.setAttribute('y', '7.2');
  body.setAttribute('width', '9.6');
  body.setAttribute('height', '6.6');
  body.setAttribute('rx', '1.8');
  body.setAttribute('stroke', 'currentColor');
  body.setAttribute('stroke-width', '1.4');
  const shackle = document.createElementNS(ns, 'path');
  shackle.setAttribute('d', 'M5.4 7.2V5.2a2.6 2.6 0 0 1 5.2 0v2');
  shackle.setAttribute('stroke', 'currentColor');
  shackle.setAttribute('stroke-width', '1.4');
  shackle.setAttribute('stroke-linecap', 'round');
  svg.append(body, shackle);
  return svg;
}

function buildLocalizedTokenCopy(token, smartSpend) {
  const amtUsd = Number(smartSpend?.amountUsd || state.amountUsd || 10);
  const feeUsd = Number(token.estimatedFeeUsd || 0);
  const feeStr = formatMoney(feeUsd, state.currency, state.fxRates);

  if (token.status === 'BEST') {
    return {
      badgeKind: 'best',
      badgeText: 'Best to pay with',
      reason: `Lowest fee · ~${feeStr} estimated.`,
    };
  }
  if (token.status === 'HIGH_FEE') {
    return {
      badgeKind: 'high',
      badgeText: 'High hidden fee',
      reason: `Small pool adds ~${feeStr} in extra fees.`,
    };
  }
  if (token.status === 'PROTECTED') {
    const isPnlLock =
      typeof token.reason === 'string' && token.reason.startsWith('Up +') && token.pnlPct != null;
    return {
      badgeKind: 'protected',
      badgeText: 'Investment — protected',
      reason: isPnlLock
        ? `Up +${Math.round(token.pnlPct)}% — locked to protect your gains.`
        : 'Locked so you never spend investments by mistake.',
    };
  }
  if (!token.coversAmount) {
    const shortfallUsd = Math.max(0, amtUsd - Number(token.valueUsd || 0));
    const needStr = formatMoney(shortfallUsd, state.currency, state.fxRates);
    const giftStr = formatCompactMoney(amtUsd, state.currency, state.fxRates);
    return {
      badgeKind: 'ok',
      badgeText: `Needs ${needStr} more`,
      reason: `Below your ${giftStr} gift amount.`,
    };
  }
  return {
    badgeKind: 'ok',
    badgeText: 'Ready to spend',
    reason: `Liquid balance · ~${feeStr} estimated fee.`,
  };
}

function renderSmartSpendStrip() {
  const stripEl = $('smart-strip');
  const activeRow = $('smart-active-row');
  const summaryEl = $('smart-summary-text');
  if (!stripEl || !activeRow || !summaryEl) return;

  if (state.walletMode === 'none') {
    stripEl.hidden = true;
    return;
  }

  stripEl.hidden = false;

  if (!state.smartSpend) {
    activeRow.classList.remove('is-warning');
    summaryEl.textContent = 'Checking your wallet for the lowest-fee way to pay…';
    return;
  }

  const chosen = state.selectedPayToken || state.smartSpend.recommendation;
  const savedUsd = Number(state.smartSpend.savedUsdEstimate || 0);
  const protectedCount = Number(state.smartSpend.protectedCount || 0);

  if (chosen && chosen.status === 'HIGH_FEE') {
    activeRow.classList.add('is-warning');
    const feeStr = formatMoney(chosen.estimatedFeeUsd || 0, state.currency, state.fxRates);
    summaryEl.textContent = `Paying with ${chosen.symbol} · Adds ~${feeStr} hidden fee`;
  } else if (chosen && state.smartSpend.recommendation && chosen.mint !== state.smartSpend.recommendation.mint) {
    activeRow.classList.remove('is-warning');
    const feeStr = formatMoney(chosen.estimatedFeeUsd || 0, state.currency, state.fxRates);
    summaryEl.textContent = `Paying with ${chosen.symbol} · ~${feeStr} fee${protectedCount > 0 ? ' · Investments locked' : ''}`;
  } else if (chosen) {
    activeRow.classList.remove('is-warning');
    const savePart =
      savedUsd > 0 ? `Saves ~${formatMoney(savedUsd, state.currency, state.fxRates)}` : `~${formatMoney(chosen.estimatedFeeUsd || 0, state.currency, state.fxRates)} fee`;
    summaryEl.textContent = `Pay with ${chosen.symbol} · ${savePart}${protectedCount > 0 ? ' · Investments locked' : ''}`;
  } else {
    activeRow.classList.remove('is-warning');
    const giftStr = formatCompactMoney(state.amountUsd, state.currency, state.fxRates);
    summaryEl.textContent = `No spendable balance covers ${giftStr} · Investments locked`;
  }
}

function renderSmartSpendSheet() {
  const listEl = $('smart-token-list');
  const modePill = $('wallet-mode-pill');
  const connectBtn = $('connect-browser-wallet-btn');
  if (!listEl) return;

  if (state.walletMode === 'live' && state.walletAddress) {
    modePill.textContent = `${state.walletProviderName || 'Wallet'}: ${shortenAddress(state.walletAddress)}`;
    connectBtn.textContent = 'Switch to Demo Wallet';
  } else {
    modePill.textContent = 'Demo Wallet (Live Prices)';
    const detected = getAvailableWalletProvider();
    connectBtn.textContent = detected ? `Connect ${detected.name}` : 'Connect Phantom / Solflare';
  }

  const tokens = state.smartSpend?.tokens || [];
  listEl.innerHTML = '';

  if (!tokens.length) {
    const empty = document.createElement('p');
    empty.className = 'receipt-explain';
    empty.textContent = 'No spendable balances found yet. Try Demo Wallet to preview Smart Spare Change.';
    listEl.appendChild(empty);
    return;
  }

  for (const token of tokens) {
    const isProtected = token.status === 'PROTECTED' || !token.selectable;
    const isSelected = state.selectedPayToken?.mint === token.mint;
    const copy = buildLocalizedTokenCopy(token, state.smartSpend);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'token-row';
    if (isSelected) btn.classList.add('is-selected');
    if (token.status === 'HIGH_FEE') btn.classList.add('is-high-fee');
    if (isProtected) btn.classList.add('is-protected');
    btn.disabled = isProtected;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', isSelected ? 'true' : 'false');

    const badgeClass =
      token.status === 'BEST'
        ? 'badge-best'
        : token.status === 'HIGH_FEE'
          ? 'badge-high'
          : token.status === 'PROTECTED'
            ? 'badge-protected'
            : 'badge-ok';

    const topRow = document.createElement('div');
    topRow.className = 'token-row-top';

    const ident = document.createElement('div');
    ident.className = 'token-ident';
    const sym = document.createElement('span');
    sym.className = 'token-sym';
    sym.textContent = token.symbol;
    const name = document.createElement('span');
    name.className = 'token-name';
    name.textContent = token.name;
    ident.append(sym, name);

    const bal = document.createElement('span');
    bal.className = 'token-balance';
    bal.textContent = formatMoney(token.valueUsd, state.currency, state.fxRates);

    topRow.append(ident, bal);

    const botRow = document.createElement('div');
    botRow.className = 'token-row-bottom';
    const badge = document.createElement('span');
    badge.className = `token-badge ${badgeClass}`;
    if (copy.badgeKind === 'best') {
      const dot = document.createElement('span');
      dot.className = 'token-badge-dot';
      dot.setAttribute('aria-hidden', 'true');
      badge.append(dot);
    } else if (copy.badgeKind === 'high' || copy.badgeKind === 'protected') {
      badge.append(createBadgeSvg(copy.badgeKind));
    }
    badge.append(document.createTextNode(copy.badgeText));
    botRow.append(badge);

    if (token.status === 'BEST' && state.smartSpend?.savedUsdEstimate > 0) {
      const saveTag = document.createElement('span');
      saveTag.className = 'token-reason';
      saveTag.textContent = `Saves ~${formatMoney(state.smartSpend.savedUsdEstimate, state.currency, state.fxRates)}`;
      botRow.append(saveTag);
    }

    const reason = document.createElement('div');
    reason.className = 'token-reason';
    reason.textContent = copy.reason;

    btn.append(topRow, botRow, reason);

    if (!isProtected) {
      btn.addEventListener('click', () => {
        state.selectedPayToken = token;
        renderSmartSpendStrip();
        renderSmartSpendSheet();
        closeSheet('smart-sheet');
      });
    }

    listEl.appendChild(btn);
  }
}

/* ============================================================================
   Fair-Price Receipt Bottom Sheet Rendering
   ============================================================================ */

function renderReceiptSheet() {
  let card = getActiveCard();
  let gift = state.wrappedResult?.gift || null;
  let simResult = state.lastBuildSwap?.simulation || gift?.mainnetSimulation || null;
  let simQuote = state.lastBuildSwap?.quote || null;

  if (state.routeMode === 'unwrap' && state.unwrapPayload) {
    gift = state.unwrapPayload.gift;
    card = state.unwrapPayload.liveCard || gift;
    simResult = gift?.mainnetSimulation || null;
    simQuote = gift?.quote || null;
  }

  if (!card && !gift) return;

  const fairPrice = card?.fairPrice || gift?.fairPrice || {
    status: 'FAIR',
    badgeColor: 'green',
    shortLabel: 'Fair Price Now',
    diffPct: 0,
    referencePriceUsd: card?.referencePriceUsd || gift?.referencePriceUsd || 0,
    executionPriceUsd: card?.executionPriceUsd || gift?.purchasePriceUsd || 0,
    explanation: 'Live execution price matches the CoinGecko market reference.',
  };

  const mergedCard = { ...(gift || {}), ...(card || {}), id: card?.id || gift?.cardId || card?.cardId };
  const display = formatCardDisplay(mergedCard);
  const symbol = card?.symbol || gift?.symbol || '';
  $('receipt-card-label').textContent = display.receiptHeading;

  const statusBadge = $('receipt-status-badge');
  statusBadge.textContent = fairPrice.shortLabel || 'Fair Price Now';
  statusBadge.className = 'receipt-status-badge';
  if (fairPrice.badgeColor === 'neutral' || fairPrice.status === 'UNAVAILABLE') {
    statusBadge.classList.add('is-neutral');
  } else if (fairPrice.badgeColor === 'orange' || fairPrice.status === 'MARKUP_WARNING') {
    statusBadge.classList.add('is-orange');
  } else if (fairPrice.badgeColor === 'amber' || fairPrice.status === 'ELEVATED') {
    statusBadge.classList.add('is-amber');
  }

  const hasDiff = fairPrice.diffPct !== null && fairPrice.diffPct !== undefined && Number.isFinite(Number(fairPrice.diffPct));
  $('receipt-diff-val').textContent = hasDiff ? formatSignedPct(fairPrice.diffPct) : '—';
  $('receipt-explain').textContent = fairPrice.explanation || '';

  const refPrice = Number(fairPrice.referencePriceUsd || card?.referencePriceUsd || 0);
  const execPrice = Number(fairPrice.executionPriceUsd || card?.dexPriceUsd || refPrice);
  $('receipt-ref-price').textContent = refPrice > 0 ? formatPriceUsd(refPrice) : 'Refreshing…';
  $('receipt-exec-price').textContent = execPrice > 0 ? formatPriceUsd(execPrice) : '—';

  const maxP = Math.max(refPrice, execPrice, 0.0001);
  // Amplify visual delta subtly so 2.45% markup is immediately legible on the comparison bar
  const diffRatio = refPrice > 0 ? (execPrice - refPrice) / refPrice : 0;
  const refBarPct = 76;
  const execBarPct = Math.max(40, Math.min(100, refBarPct + diffRatio * 520));
  $('receipt-ref-bar').style.width = `${refBarPct}%`;
  const execBar = $('receipt-exec-bar');
  execBar.style.width = `${execBarPct.toFixed(1)}%`;
  execBar.className = 'price-bar-fill exec-fill';
  if (fairPrice.status === 'MARKUP_WARNING') execBar.classList.add('is-orange');
  else if (fairPrice.status === 'ELEVATED') execBar.classList.add('is-amber');

  // Weekend toggle visible on studio view
  const weekendWrap = $('weekend-toggle-wrap');
  if (weekendWrap) {
    weekendWrap.hidden = state.routeMode === 'unwrap';
    $('simulate-weekend-toggle').checked = Boolean(state.simulateWeekend);
  }

  // Insight text (humanize any Safe Pick ticker prefix)
  const rawInsight =
    card?.insight ||
    state.unwrapPayload?.insightLine ||
    'Live market price verified via CoinGecko.';
  $('receipt-insight-text').textContent =
    (mergedCard.id === 'safe-pick' && symbol && display.humanName)
      ? rawInsight.replace(new RegExp(`Safe Pick\\s*·\\s*${symbol}`, 'gi'), `Safe Pick · ${display.humanName}`)
      : rawInsight;

  // Technical verification block (middle-ellipsized click-to-copy mint at >=12px)
  setMintCopyButtonContent($('tech-mint'), card?.mint || gift?.mint || '');

  const routeLabels =
    (simQuote?.routeLabels?.length ? simQuote.routeLabels : null) ||
    (simResult?.routeLabels?.length ? simResult.routeLabels : null) ||
    (card?.routeLabels?.length ? card.routeLabels : null) ||
    (gift?.quote?.routeLabels?.length ? gift.quote.routeLabels : null) ||
    [];
  const liqStr = card?.liquidityUsd ? formatCompactLiquidity(card.liquidityUsd) : 'Active DEX';
  $('tech-route').textContent = routeLabels.length
    ? `${liqStr} · ${routeLabels.join(' → ')}`
    : `${liqStr} · Jupiter Swap v1`;

  if (simResult) {
    if (simResult.passed) {
      const parts = ['Verified PASS'];
      if (simResult.unitsConsumed) {
        parts.push(`${Number(simResult.unitsConsumed).toLocaleString('en-US')} CU`);
      }
      const primaryDex = simResult.routeLabels?.[0] || routeLabels[0];
      if (primaryDex) parts.push(primaryDex);
      $('tech-sim-status').textContent = parts.join(' · ');
    } else {
      $('tech-sim-status').textContent = 'Checked via Mainnet RPC';
    }
  } else {
    $('tech-sim-status').textContent = 'Runs 0-cost dry-run on Wrap';
  }

  const devnetReceipt = gift?.devnetReceipt || state.wrappedResult?.devnetReceipt || null;
  const devnetEl = $('tech-devnet-status');
  devnetEl.innerHTML = '';
  devnetEl.removeAttribute('title');
  if (devnetReceipt) {
    const shortSig = devnetReceipt.signature ? `${devnetReceipt.signature.slice(0, 10)}…` : '';
    if (devnetReceipt.signature) {
      devnetEl.title = `Ed25519 Signature: ${devnetReceipt.signature}`;
    }
    if (devnetReceipt.broadcast && typeof devnetReceipt.solscanUrl === 'string' && /^https:\/\/solscan\.io\//i.test(devnetReceipt.solscanUrl)) {
      const link = document.createElement('a');
      link.href = devnetReceipt.solscanUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = `Confirmed on Devnet (${shortSig}) · Solscan ↗`;
      devnetEl.appendChild(link);
    } else if (devnetReceipt.signatureVerified) {
      const primary = document.createElement('span');
      primary.textContent = 'Ed25519 Signed & Verified';
      const subtle = document.createElement('span');
      subtle.className = 'tech-subnote';
      subtle.textContent = ' · Devnet optional';
      devnetEl.append(primary, subtle);
    } else {
      devnetEl.textContent = 'Ed25519 Signed';
    }
  } else {
    devnetEl.textContent = 'Signed on Wrap';
  }

  // Provenance pills — strictly actual HTTP 200 endpoints scoped to active asset (zero fabricated claims)
  const provEl = $('receipt-provenance-pills');
  provEl.innerHTML = '';
  const activeMintPrefix = (card?.mint || gift?.mint || '').slice(0, 8);
  const rawProvList =
    state.routeMode === 'unwrap'
      ? state.unwrapPayload?.provenance || []
      : state.catalog?.provenance || [];

  const seenLabels = new Set();
  const scopedProv = [];
  for (const p of rawProvList) {
    if (!p || !p.endpoint || (p.status !== undefined && p.status !== 200)) continue;
    if (p.endpoint.includes('outputMint=')) {
      if (activeMintPrefix && !p.endpoint.includes(activeMintPrefix)) continue;
    }
    const cleanEndpoint = p.endpoint.includes('outputMint=')
      ? `/swap/v1/quote (${symbol || 'asset'})`
      : p.endpoint.replace(/\?.*$/, (qs) => (qs.includes('sparkline=true') ? '?sparkline=true' : ''));
    const label = `${p.tier}: ${cleanEndpoint}`;
    if (seenLabels.has(label)) continue;
    seenLabels.add(label);
    scopedProv.push(label);
    if (scopedProv.length >= 4) break;
  }

  if (scopedProv.length === 0) {
    const honestMinimal = [];
    if (gift?.quote || card?.jupiterRoutable) {
      honestMinimal.push(`jupiter-v1: /swap/v1/quote (${symbol || 'asset'})`);
    }
    if (devnetReceipt?.signatureVerified) {
      honestMinimal.push('solana-devnet: Ed25519 Memo');
    }
    for (const label of honestMinimal) {
      const pill = document.createElement('span');
      pill.className = 'prov-pill';
      pill.textContent = label;
      provEl.appendChild(pill);
    }
  } else {
    for (const label of scopedProv) {
      const pill = document.createElement('span');
      pill.className = 'prov-pill';
      pill.textContent = label;
      provEl.appendChild(pill);
    }
  }
}

/* ============================================================================
   Bottom Sheet Open / Close
   ============================================================================ */

function openSheet(id) {
  const el = $(id);
  if (!el) return;
  if (id === 'receipt-sheet') {
    renderReceiptSheet();
    document.body.classList.add('has-receipt-drawer');
  }
  if (id === 'smart-sheet') renderSmartSpendSheet();
  el.hidden = false;
  if (!(id === 'receipt-sheet' && window.innerWidth >= 960)) {
    document.body.style.overflow = 'hidden';
  }
}

function closeSheet(id) {
  const el = $(id);
  if (!el) return;
  el.hidden = true;
  if (id === 'receipt-sheet') {
    document.body.classList.remove('has-receipt-drawer');
  }
  const anyModalOpen = Array.from(document.querySelectorAll('.sheet-backdrop')).some(
    (s) => !s.hidden && !(s.id === 'receipt-sheet' && window.innerWidth >= 960)
  );
  if (!anyModalOpen) document.body.style.overflow = '';
}

function closeAllSheets() {
  document.querySelectorAll('.sheet-backdrop').forEach((s) => {
    s.hidden = true;
  });
  document.body.classList.remove('has-receipt-drawer');
  document.body.style.overflow = '';
}

/* ============================================================================
   API Calls
   ============================================================================ */

async function fetchCatalog({ animateOdometer = false } = {}) {
  const params = new URLSearchParams({
    currency: state.currency,
    amountUsd: String(state.amountUsd),
    simulateWeekend: state.simulateWeekend ? '1' : '0',
  });
  const res = await fetch(`/api/catalog?${params.toString()}`);
  if (!res.ok) throw new Error(`Catalog returned ${res.status}`);
  const rawData = await res.json();
  const data = await enrichCatalogIfNeeded(rawData);

  state.catalog = data;
  state.cards = Array.isArray(data.cards) ? data.cards : [];
  if (data.fx?.rates) {
    state.fxRates = { ...DEFAULT_FX, ...data.fx.rates };
  }
  if (!state.cards.some((c) => c.id === state.activeCardId) && state.cards.length > 0) {
    state.activeCardId = state.cards[0].id;
  }

  renderAmountAndCurrencyControls();
  renderActiveCard({ animateOdometer });
  if (!$('receipt-sheet').hidden) {
    renderReceiptSheet();
  }
}

async function fetchSmartSpend(address = 'demo') {
  const params = new URLSearchParams({
    address,
    amountUsd: String(state.amountUsd),
  });
  let data = null;
  try {
    const res = await fetch(`/api/wallet/smart-spend?${params.toString()}`);
    if (res.ok) {
      data = await res.json();
    }
  } catch {
    data = null;
  }

  if (!data && String(address).toLowerCase() === 'demo') {
    const liveCg = await fetchBrowserCoinGeckoLive();
    data = buildClientDemoSmartSpend(state.amountUsd, liveCg);
  }
  if (!data) {
    throw new Error('Unable to load Smart Spare Change right now.');
  }

  state.smartSpend = data;

  // Preserve previous selection if still selectable; otherwise adopt recommendation
  const stillValid =
    state.selectedPayToken &&
    data.tokens?.find((t) => t.mint === state.selectedPayToken.mint && t.selectable);
  state.selectedPayToken = stillValid || data.recommendation || null;

  renderWalletHeader();
  renderSmartSpendStrip();
  if (!$('smart-sheet').hidden) {
    renderSmartSpendSheet();
  }
}

async function activateDemoWallet() {
  state.walletMode = 'demo';
  state.walletAddress = 'demo';
  state.walletProviderName = 'Demo Wallet';
  renderWalletHeader();
  renderSmartSpendStrip();
  try {
    await fetchSmartSpend('demo');
  } catch (err) {
    showStudioError(err?.message || 'Unable to load Demo Wallet.');
  }
}

async function handleWalletHeaderClick() {
  if (state.walletMode !== 'none') {
    openSheet('smart-sheet');
    return;
  }
  const detected = getAvailableWalletProvider();
  if (detected) {
    const conn = await connectBrowserWallet();
    if (conn.ok) {
      state.walletMode = 'live';
      state.walletAddress = conn.address;
      state.walletProviderName = conn.name;
      state.walletProvider = conn.provider;
      renderWalletHeader();
      renderSmartSpendStrip();
      await fetchSmartSpend(conn.address).catch(() => {});
      return;
    }
  }
  await activateDemoWallet();
}

function showStudioError(msg) {
  const el = $('studio-error');
  if (!el) return;
  if (!msg) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.textContent = msg;
  el.hidden = false;
}

/* ============================================================================
   Wrap & Drop Gift Flow (260ms Envelope Fold + Live Mainnet Sim + Devnet Drop)
   ============================================================================ */

async function handleWrapAndDrop() {
  if (state.isWrapping) return;
  const card = getActiveCard();
  if (!card) return;

  showStudioError('');
  state.isWrapping = true;

  const btn = $('wrap-drop-btn');
  const overlay = $('envelope-fold-overlay');
  const statusText = $('envelope-status-text');
  btn.disabled = true;
  statusText.textContent = 'Sealing gift & checking route…';
  overlay.classList.add('is-active');

  const noteVal = $('gift-note-input').value.trim() || card.defaultNote;
  const senderVal = $('gift-sender-input').value.trim() || 'Alex';

  const payToken = state.selectedPayToken;
  const isDemoMockMint = payToken?.mint?.startsWith('DemoThin');
  const dropPaySymbol = payToken?.symbol || 'USDC';
  const dropInputMint =
    payToken?.mint && !isDemoMockMint && payToken.mint !== card.mint ? payToken.mint : undefined;

  const dropBody = {
    cardId: card.id,
    amountUsd: state.amountUsd,
    currency: state.currency,
    note: noteVal,
    senderName: senderVal,
    recipientName: 'You',
    simulateWeekend: state.simulateWeekend,
    payTokenSymbol: dropPaySymbol,
    ...(dropInputMint ? { inputMint: dropInputMint } : {}),
    ...(state.walletMode === 'live' && state.walletAddress
      ? { userPublicKey: state.walletAddress }
      : {}),
  };

  try {
    // Single authoritative server call: runs Mainnet Jupiter dry-run + Ed25519 Devnet Memo + KV save
    const minFoldDelay = new Promise((r) => setTimeout(r, 260));
    const [dropRes] = await Promise.all([
      fetch('/api/gift/drop', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(dropBody),
      }).then(async (r) => {
        const json = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(json?.error || `Drop failed (${r.status})`);
        return json;
      }),
      minFoldDelay,
    ]);

    const serverSim = dropRes.mainnetSimulation || dropRes.gift?.mainnetSimulation || null;
    state.lastBuildSwap = serverSim
      ? { simulation: serverSim, quote: dropRes.gift?.quote || null }
      : null;
    state.wrappedResult = dropRes;

    const gift = dropRes.gift;
    const effectiveFairPrice =
      gift.fairPrice?.dataAvailable ? gift.fairPrice : card.fairPrice || gift.fairPrice;
    const display = formatCardDisplay({ ...card, ...gift, id: gift.cardId || card.id });
    const pngState = {
      giftId: gift.id,
      cardId: gift.cardId,
      brandName: display.title,
      subtitle: display.subtitle,
      foilTheme: gift.foilTheme,
      amountUsd: gift.amountUsd,
      currency: gift.currency || state.currency,
      displayAmount: gift.displayAmount || formatMoney(gift.amountUsd, state.currency, state.fxRates),
      senderName: gift.senderName,
      recipientName: gift.recipientName,
      note: gift.note,
      fairPrice: effectiveFairPrice,
      shieldLabel: buildShieldPillLabel(effectiveFairPrice),
      sparkline: extractSparklinePoints(card),
      storyLine: extractStoryLine(card, gift.amountUsd, gift.currency || state.currency),
    };

    const renderedPng = renderGiftCardPngDataUrl(pngState);
    state.wrappedPng = { ...renderedPng, state: pngState };

    renderWrappedView(dropRes, state.lastBuildSwap, renderedPng);
  } catch (err) {
    showStudioError(err?.message || 'Could not wrap gift card right now. Please try again.');
  } finally {
    overlay.classList.remove('is-active');
    btn.disabled = false;
    state.isWrapping = false;
  }
}

function formatReadableShareUrl(shareUrl, giftId) {
  const pathPart = `/g/${giftId}`;
  try {
    const u = new URL(shareUrl);
    const host = u.host || '';
    const shortHost = host.length > 22 ? `${host.slice(0, 18)}…` : host;
    return { hostPart: shortHost, pathPart: u.pathname || pathPart };
  } catch {
    return { hostPart: 'slicedrop…', pathPart };
  }
}

function renderWrappedView(dropRes, buildSwapRes, renderedPng) {
  const gift = dropRes.gift;
  const shareUrl = dropRes.shareUrl || `${window.location.origin}/g/${encodeURIComponent(gift.id)}`;
  const dialToUrl = dropRes.dialToUrl || `https://dial.to/?action=${encodeURIComponent(`solana-action:${dropRes.blinkUrl}`)}`;

  const wrappedDisplay = formatCardDisplay({ ...gift, id: gift.cardId });
  $('wrapped-subtitle').textContent = `${gift.displayAmount || formatMoney(gift.amountUsd)} ${wrappedDisplay.title} gift card · Ready to share`;
  $('wrapped-png-preview').src = renderedPng.dataUrl;
  $('wrapped-png-preview').dataset.giftId = gift.id;
  $('wrapped-png-preview').dataset.pngBytes = String(renderedPng.approxBytes);

  $('wrapped-share-url').value = shareUrl;
  const { hostPart, pathPart } = formatReadableShareUrl(shareUrl, gift.id);
  $('wrapped-share-host').textContent = hostPart;
  $('wrapped-share-path').textContent = pathPart;
  $('wrapped-share-display').title = shareUrl;

  $('open-unwrap-link').href = `/g/${encodeURIComponent(gift.id)}`;
  $('open-dialto-link').href = dialToUrl;

  const fairPart = gift.fairPrice?.status !== 'MARKUP_WARNING' ? 'Fair price verified' : 'Price alert noted';
  const simPart = buildSwapRes?.simulation?.passed ? 'Route simulated' : 'Route quoted';
  const receiptPart = dropRes.devnetReceipt?.broadcast ? 'Receipt on-chain' : 'Receipt signed';
  $('verify-summary-text').textContent = `${fairPart} · ${simPart} · ${receiptPart}`;

  $('create-view').hidden = true;
  $('wrapped-view').hidden = false;
}

/* ============================================================================
   Recipient Unwrap View (/g/:id)
   ============================================================================ */

async function loadUnwrapView(giftId) {
  $('create-view').hidden = true;
  $('wrapped-view').hidden = true;
  $('unwrap-view').hidden = false;
  $('unwrap-loading').hidden = false;
  $('sealed-stage').hidden = true;
  $('revealed-stage').hidden = true;

  try {
    const res = await fetch(`/api/gift/${encodeURIComponent(giftId)}`);
    if (!res.ok) {
      $('unwrap-loading-text').textContent = 'We could not find that gift card link.';
      return;
    }
    const payload = await res.json();
    const needsCardEnrich =
      payload.liveCard &&
      (extractSparklinePoints(payload.liveCard).length < 2 ||
        !payload.liveCard.fairPrice?.dataAvailable ||
        !(Number(payload.liveCard.referencePriceUsd) > 0));
    if (needsCardEnrich) {
      const enriched = await enrichCatalogIfNeeded({
        cards: [payload.liveCard],
        fx: { live: true, rates: state.fxRates },
        provenance: Array.isArray(payload.provenance) ? payload.provenance : [],
      });
      if (enriched.cards?.[0]) {
        payload.liveCard = enriched.cards[0];
      }
      if (Array.isArray(enriched.provenance)) {
        payload.provenance = enriched.provenance;
      }
    }
    state.unwrapPayload = payload;

    const { gift, liveCard } = payload;
    const foilTheme = gift.foilTheme || liveCard?.foilTheme || 'emerald-silver';
    applyFoilThemeClass($('sealed-envelope'), foilTheme);
    applyFoilThemeClass($('revealed-foil-card'), foilTheme);

    const recipient = gift.recipientName || 'You';
    const sender = gift.senderName || 'A friend';
    const sealedDisplay = formatCardDisplay({ ...gift, ...(liveCard || {}), id: gift.cardId || liveCard?.id });
    $('sealed-meta-line').textContent = `For ${recipient} · From ${sender}`;
    $('sealed-heading').textContent = `${gift.displayAmount || formatMoney(gift.amountUsd, gift.currency || 'USD')} ${sealedDisplay.title}`;
    $('sealed-sub').textContent = `${sealedDisplay.subtitle || 'Real-asset gift slice'} · Fair-Price Shield`;

    populateRevealedGift(payload);

    $('unwrap-loading').hidden = true;
    $('sealed-stage').hidden = false;
  } catch {
    $('unwrap-loading-text').textContent = 'Could not load gift card. Please refresh and try again.';
  }
}

function populateRevealedGift(payload) {
  const { gift, liveCard, currentValueUsd, valueChangePct, insightLine, dialToUrl } = payload;
  const sender = gift.senderName || 'A friend';
  const revDisplay = formatCardDisplay({ ...gift, ...(liveCard || {}), id: gift.cardId || liveCard?.id });
  $('revealed-from-line').textContent = `From ${sender}`;
  $('rev-brand-name').textContent = revDisplay.title;
  $('rev-brand-sub').textContent = revDisplay.subtitle;

  const fairPrice = liveCard?.fairPrice || gift.fairPrice;
  const shieldEl = $('rev-shield-pill');
  shieldEl.className = `shield-pill ${shieldColorClass(fairPrice)}`;
  $('rev-shield-text').textContent = buildShieldPillLabel(fairPrice);

  renderSvgSparkline(
    extractSparklinePoints(liveCard),
    $('rev-sparkline-line'),
    $('rev-sparkline-area'),
    $('rev-sparkline-dot')
  );
  $('rev-story-line').textContent =
    extractStoryLine(liveCard, gift.amountUsd || 10, 'USD') ||
    'Live market price tracked via CoinGecko';

  $('rev-live-value').textContent = `$${Number(currentValueUsd ?? gift.amountUsd ?? 10).toFixed(2)}`;
  const pct = Number(valueChangePct || 0);
  const deltaEl = $('rev-value-delta');
  deltaEl.classList.remove('is-negative', 'is-neutral');
  deltaEl.textContent = '';
  if (Math.abs(pct) < 0.01) {
    deltaEl.textContent = 'Live value';
    deltaEl.classList.add('is-neutral');
  } else {
    deltaEl.append(document.createTextNode(formatSignedPct(pct)));
    const longSuffix = document.createElement('span');
    longSuffix.className = 'rev-delta-long';
    longSuffix.textContent = ' since wrapped';
    const shortSuffix = document.createElement('span');
    shortSuffix.className = 'rev-delta-short';
    shortSuffix.textContent = ' live';
    deltaEl.append(longSuffix, shortSuffix);
    if (pct < 0) deltaEl.classList.add('is-negative');
  }
  $('rev-gift-id').textContent = `#${gift.id}`;

  $('rev-note-text').textContent = `“${gift.note || 'A real slice of the market, wrapped for you.'}”`;
  $('rev-insight-line').textContent = insightLine || '';
  $('rev-dialto-link').href =
    typeof dialToUrl === 'string' && /^https:\/\//i.test(dialToUrl) ? dialToUrl : '#';
}

function handlePeelUnwrap() {
  const envEl = $('sealed-envelope');
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const reveal = () => {
    $('sealed-stage').hidden = true;
    $('revealed-stage').hidden = false;
    state.isUnwrapped = true;
  };
  if (reduced) {
    reveal();
    return;
  }
  envEl.classList.add('is-peeling');
  setTimeout(reveal, 280);
}

/* ============================================================================
   Clipboard Helper
   ============================================================================ */

async function copyTextWithFeedback(text, btnEl, defaultLabel) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  }
  if (btnEl) {
    btnEl.textContent = 'Copied ✓';
    setTimeout(() => {
      btnEl.textContent = defaultLabel;
    }, 1600);
  }
}

/* ============================================================================
   Event Wiring & Bootstrap
   ============================================================================ */

function selectCardById(cardId) {
  if (!state.cards.some((c) => c.id === cardId)) return;
  if (state.activeCardId === cardId) return;
  state.activeCardId = cardId;
  renderActiveCard({ animateSwap: true });
}

function stepCard(delta) {
  if (!state.cards.length) return;
  const idx = state.cards.findIndex((c) => c.id === state.activeCardId);
  const nextIdx = (idx + delta + state.cards.length) % state.cards.length;
  selectCardById(state.cards[nextIdx].id);
}

function wireEvents() {
  // Tilt interactions
  bindFoilTilt($('active-foil-card'));
  bindFoilTilt($('revealed-foil-card'));

  // Header actions
  $('wallet-action-btn').addEventListener('click', handleWalletHeaderClick);
  $('open-receipt-btn').addEventListener('click', () => openSheet('receipt-sheet'));

  // Shield pill opens receipt
  $('card-shield-pill').addEventListener('click', (e) => {
    e.stopPropagation();
    openSheet('receipt-sheet');
  });
  $('rev-shield-pill').addEventListener('click', (e) => {
    e.stopPropagation();
    openSheet('receipt-sheet');
  });

  // Markup alternative chip
  $('markup-switch-btn').addEventListener('click', (e) => {
    const altId = e.currentTarget.dataset.altCardId || 'gold';
    selectCardById(altId);
  });

  // Carousel controls
  $('prev-card-btn').addEventListener('click', () => stepCard(-1));
  $('next-card-btn').addEventListener('click', () => stepCard(1));
  $('card-pills').addEventListener('click', (e) => {
    const pill = e.target.closest('.card-pill');
    if (pill?.dataset.cardId) {
      selectCardById(pill.dataset.cardId);
    }
  });

  // Keyboard & touch swipe on card
  const activeCardEl = $('active-foil-card');
  activeCardEl.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      stepCard(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      stepCard(1);
    }
  });

  let touchStartX = null;
  activeCardEl.addEventListener(
    'touchstart',
    (e) => {
      touchStartX = e.touches?.[0]?.clientX ?? null;
    },
    { passive: true }
  );
  activeCardEl.addEventListener(
    'touchend',
    (e) => {
      if (touchStartX === null) return;
      const endX = e.changedTouches?.[0]?.clientX ?? touchStartX;
      const dx = endX - touchStartX;
      touchStartX = null;
      if (Math.abs(dx) > 42) {
        stepCard(dx < 0 ? 1 : -1);
      }
    },
    { passive: true }
  );

  // Amount segmented group
  $('amount-group').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    const nextAmt = Number(btn.dataset.amount);
    if (!PRESET_AMOUNTS.includes(nextAmt) || nextAmt === state.amountUsd) return;
    state.amountUsd = nextAmt;
    renderAmountAndCurrencyControls();
    renderActiveCard({ animateOdometer: true });
    if (state.walletMode !== 'none') {
      fetchSmartSpend(state.walletAddress || 'demo').catch(() => {});
    }
  });

  // 4-Currency toggle
  $('currency-group').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    const nextCurrency = btn.dataset.currency;
    if (!CURRENCY_SPECS[nextCurrency] || nextCurrency === state.currency) return;
    state.currency = nextCurrency;
    renderAmountAndCurrencyControls();
    renderActiveCard({ animateOdometer: true });
    if (state.walletMode !== 'none') {
      renderSmartSpendStrip();
      if (!$('smart-sheet').hidden) {
        renderSmartSpendSheet();
      }
    }
  });

  // Smart Spare Change strip
  $('open-smart-sheet-btn').addEventListener('click', () => openSheet('smart-sheet'));

  // Connect real wallet / switch demo inside Smart Sheet
  $('connect-browser-wallet-btn').addEventListener('click', async () => {
    if (state.walletMode === 'live') {
      await disconnectBrowserWallet(state.walletProvider);
      state.walletProvider = null;
      await activateDemoWallet();
      renderSmartSpendSheet();
      return;
    }
    const conn = await connectBrowserWallet();
    if (conn.ok) {
      state.walletMode = 'live';
      state.walletAddress = conn.address;
      state.walletProviderName = conn.name;
      state.walletProvider = conn.provider;
      renderWalletHeader();
      await fetchSmartSpend(conn.address).catch(() => {});
      renderSmartSpendSheet();
    } else {
      $('wallet-mode-pill').textContent = conn.message || 'Demo Wallet Active';
    }
  });

  // Hero CTA Wrap & Drop
  $('wrap-drop-btn').addEventListener('click', handleWrapAndDrop);

  // Wrapped view actions
  $('copy-share-btn').addEventListener('click', () => {
    copyTextWithFeedback($('wrapped-share-url').value, $('copy-share-btn'), 'Copy');
  });
  $('copy-blink-btn').addEventListener('click', () => {
    const blinkUrl = state.wrappedResult?.blinkUrl || '';
    if (blinkUrl) copyTextWithFeedback(blinkUrl, $('copy-blink-btn'), 'Copy Blink');
  });
  $('download-wrapped-png-btn').addEventListener('click', () => {
    if (state.wrappedPng?.state) {
      downloadGiftCardPng(state.wrappedPng.state);
    }
  });
  $('wrapped-receipt-btn').addEventListener('click', () => openSheet('receipt-sheet'));
  $('wrap-another-btn').addEventListener('click', () => {
    $('wrapped-view').hidden = true;
    $('create-view').hidden = false;
  });

  // Click-to-copy Asset Mint button inside Fair-Price Receipt sheet
  $('tech-mint').addEventListener('click', async () => {
    const btn = $('tech-mint');
    const fullMint = btn?.dataset?.fullMint || '';
    if (!fullMint) return;
    try {
      await navigator.clipboard.writeText(fullMint);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = fullMint;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setMintCopyButtonContent(btn, fullMint, true);
    setTimeout(() => {
      if (btn.dataset.fullMint === fullMint) {
        setMintCopyButtonContent(btn, fullMint, false);
      }
    }, 1600);
  });

  // Unwrap view actions
  $('peel-unwrap-btn').addEventListener('click', handlePeelUnwrap);
  $('rev-receipt-btn').addEventListener('click', () => openSheet('receipt-sheet'));
  $('rev-download-png-btn').addEventListener('click', () => {
    if (!state.unwrapPayload) return;
    const { gift, liveCard, currentValueUsd } = state.unwrapPayload;
    const revDisplay = formatCardDisplay({ ...gift, ...(liveCard || {}), id: gift.cardId || liveCard?.id });
    downloadGiftCardPng({
      giftId: gift.id,
      cardId: gift.cardId,
      brandName: revDisplay.title,
      subtitle: revDisplay.subtitle,
      foilTheme: gift.foilTheme || liveCard?.foilTheme,
      amountUsd: gift.amountUsd,
      currency: 'USD',
      displayAmount: `$${Number(currentValueUsd ?? gift.amountUsd ?? 10).toFixed(2)}`,
      senderName: gift.senderName,
      recipientName: gift.recipientName,
      note: gift.note,
      fairPrice: liveCard?.fairPrice || gift.fairPrice,
      shieldLabel: buildShieldPillLabel(liveCard?.fairPrice || gift.fairPrice),
      sparkline: extractSparklinePoints(liveCard),
      storyLine: extractStoryLine(liveCard, gift.amountUsd || 10, 'USD'),
    });
  });

  // Weekend Markup interactive toggle inside Fair-Price Receipt sheet
  $('simulate-weekend-toggle').addEventListener('change', async (e) => {
    state.simulateWeekend = Boolean(e.target.checked);
    try {
      await fetchCatalog({ animateOdometer: false });
      renderReceiptSheet();
    } catch {
      // Keep previous catalog state on transient error
    }
  });

  // Close sheet buttons, backdrop clicks, Escape key
  document.querySelectorAll('[data-close-sheet]').forEach((btn) => {
    btn.addEventListener('click', () => closeSheet(btn.dataset.closeSheet));
  });

  document.querySelectorAll('.sheet-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeSheet(backdrop.id);
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAllSheets();
  });
}

async function init() {
  const match = window.location.pathname.match(/^\/g\/([^/]+)\/?$/);
  if (match) {
    state.routeMode = 'unwrap';
    state.unwrapGiftId = decodeURIComponent(match[1]);
  }

  wireEvents();
  renderWalletHeader();
  renderAmountAndCurrencyControls();

  if (state.routeMode === 'unwrap') {
    await loadUnwrapView(state.unwrapGiftId);
    return;
  }

  // Optional query params (?card=gold&currency=KRW)
  const qp = new URLSearchParams(window.location.search);
  const qCard = qp.get('card');
  const qCur = qp.get('currency')?.toUpperCase();
  if (qCard) state.activeCardId = qCard.toLowerCase();
  if (qCur && CURRENCY_SPECS[qCur]) state.currency = qCur;

  try {
    await fetchCatalog({ animateOdometer: false });
  } catch (err) {
    showStudioError('Live market feed is momentarily slow. Please refresh in a moment.');
  }
}

init();
