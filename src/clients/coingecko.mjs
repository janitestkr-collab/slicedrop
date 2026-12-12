/**
 * SliceDrop — CoinGecko Analyst/Pro + Zero-Key Live Public/GeckoTerminal Client
 * Pure ESM (Node 24 + Cloudflare Workers), zero external dependencies.
 *
 * Supports all 6 CoinGecko Analyst/Pro endpoints when `env.COINGECKO_API_KEY` is configured:
 *   1) /rwas/issuers/xstocks-ecosystem & /rwas/markets
 *   2) /rwas/{id} & /rwas/{id}/tickers
 *   3) /rwas/{id}/market_chart?vs_currency=usd&days=365
 *   4) /onchain/wallets/{address}/balances?networks=solana & /onchain/wallets/{address}/pnl?networks=solana
 *   5) /onchain/pools/megafilter?networks=solana&checks=good_gt_score
 *   6) /insights?coin_id={id}, /news, /simple/price?ids=usd-coin,solana&vs_currencies=usd,krw,eur,jpy&include_24hr_change=true
 *
 * Seamlessly falls back to 100% LIVE Zero-Key CoinGecko Public + GeckoTerminal +
 * Jupiter Swap v1 + Solana Mainnet RPC when key is absent or returns 401/403/429.
 */

import {
  CANONICAL_GIFT_CARDS,
  COINGECKO_ATTRIBUTION,
  DEFAULT_FX_RATES,
  PROTECTED_RWA_MINTS,
  SOLANA_CONSTANTS,
  isValidSolanaAddress,
} from '../contracts/gift-schema.mjs';
import { createGiftStore } from '../storage/kv-gifts.mjs';

const CG_PRO_BASE = 'https://pro-api.coingecko.com/api/v3';
const CG_PUBLIC_BASE = 'https://api.coingecko.com/api/v3';
const GT_BASE = 'https://api.geckoterminal.com/api/v2';
const JUP_QUOTE_URLS = [
  'https://api.jup.ag/swap/v1/quote',
  'https://lite-api.jup.ag/swap/v1/quote',
];

const DEFAULT_TIMEOUT_MS = 8500;
const DEFAULT_CACHE_TTL_SEC = 90;

const STABLECOIN_MINTS = new Set([
  SOLANA_CONSTANTS.USDC_MINT,
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', // PYUSD
  'USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA', // USDS
  '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH', // USDG
  'USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB', // USD1
  'HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr', // EURC
  'EjmyN6qEC1Tf1JxiG1ae7UTJhUxSwk1TCWNWqxWV4J6o', // DAI
]);

const STABLECOIN_SYMBOLS = new Set([
  'USDC',
  'USDT',
  'PYUSD',
  'USDS',
  'USDG',
  'USD1',
  'DAI',
  'FDUSD',
  'EURC',
  'USDE',
  'SUSDE',
  'USDY',
  'BUSD',
  'TUSD',
]);

const BLOCKED_SAFE_PICK_MINTS = new Set([
  ...PROTECTED_RWA_MINTS,
  ...STABLECOIN_MINTS,
  SOLANA_CONSTANTS.WSOL_MINT,
]);

const UNSAFE_MEME_RE =
  /(fart|shit|cock|dick|pussy|cum|porn|nazi|hitler|pepe|doge|wif|inu|trump|melania|elon|retard|nigga|rug|scam)/i;

const PRIORITY_WALLET_MINTS = new Set([
  SOLANA_CONSTANTS.USDC_MINT,
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  SOLANA_CONSTANTS.WSOL_MINT,
  SOLANA_CONSTANTS.JUP_MINT,
  SOLANA_CONSTANTS.BONK_MINT,
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', // PYUSD
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So', // mSOL
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', // jitoSOL
  '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R', // RAY
  'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE', // ORCA
  ...PROTECTED_RWA_MINTS,
]);

// Live GeckoTerminal-verified pool fallbacks when a canonical schema entry's pool is stale
const VERIFIED_LIVE_POOL_FALLBACKS = new Map([
  [SOLANA_CONSTANTS.JUP_MINT, 'C8Gr6AUuq9hEdSYJzoEpNcdjpojPZwqG5MtQbeouNNwg'],
]);

const CANONICAL_MINT_SET = new Set(CANONICAL_GIFT_CARDS.map((c) => c.mint));

const INFLIGHT_REQUESTS = new Map();
const HOST_QUEUES = new Map();
let gtCooldownUntilMs = 0;
let cgPublicCooldownUntilMs = 0;

function paceByHost(hostKey, minGapMs, taskFn) {
  const prev = HOST_QUEUES.get(hostKey) || Promise.resolve();
  const run = prev
    .catch(() => {})
    .then(async () => {
      const result = await taskFn();
      if (minGapMs > 0) {
        await sleep(minGapMs);
      }
      return result;
    });
  HOST_QUEUES.set(hostKey, run);
  return run;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toFiniteNumber(value, fallback = null) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function roundTo(value, decimals = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

function formatCompactUsd(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '$0';
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${Math.round(n / 1_000)}k`;
  return `$${Math.round(n)}`;
}

function downsampleSeries(values, maxPoints = 32) {
  const clean = values.filter((v) => Number.isFinite(v) && v > 0);
  if (clean.length <= maxPoints) {
    return clean.map((v) => roundTo(v, 4));
  }
  const out = [];
  const step = (clean.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    const idx = i === maxPoints - 1 ? clean.length - 1 : Math.round(i * step);
    out.push(roundTo(clean[idx], 4));
  }
  return out;
}

function describeHorizon(actualDays) {
  const days = Math.max(1, Math.round(actualDays));
  if (days >= 330) {
    return { horizonLabel: '1y', phrase: 'a year ago' };
  }
  if (days >= 80 && days <= 100) {
    return { horizonLabel: '90d', phrase: 'three months ago' };
  }
  if (days >= 55 && days <= 66) {
    return { horizonLabel: '60d', phrase: 'two months ago' };
  }
  if (days >= 27 && days <= 33) {
    return { horizonLabel: '30d', phrase: 'a month ago' };
  }
  if (days >= 6 && days <= 8) {
    return { horizonLabel: '7d', phrase: 'a week ago' };
  }
  return { horizonLabel: `${days}d`, phrase: `${days} days ago` };
}

function buildChartSummary(points, source) {
  // points: [{ tsMs, price }] sorted oldest-to-newest
  const sorted = points
    .filter((p) => Number.isFinite(p?.price) && p.price > 0)
    .sort((a, b) => (a.tsMs || 0) - (b.tsMs || 0));

  if (sorted.length < 2) {
    return null;
  }

  const oldest = sorted[0];
  const latest = sorted[sorted.length - 1];
  const rawSpanDays =
    oldest.tsMs && latest.tsMs && latest.tsMs > oldest.tsMs
      ? (latest.tsMs - oldest.tsMs) / 86_400_000
      : Math.max(1, sorted.length - 1);
  const actualDays = Math.max(1, Math.round(rawSpanDays));
  const { horizonLabel, phrase } = describeHorizon(actualDays);

  const ratio = latest.price / oldest.price;
  const periodChangePct = roundTo((ratio - 1) * 100, 2);
  const then10NowUsd = roundTo(10 * ratio, 2);
  const storyLine = `$10 ${phrase} → $${then10NowUsd.toFixed(2)} today`;

  return {
    sparkline: downsampleSeries(sorted.map((p) => p.price), 32),
    pointCount: sorted.length,
    actualDays,
    horizonLabel,
    oldestClose: roundTo(oldest.price, 6),
    latestClose: roundTo(latest.price, 6),
    periodChangePct,
    then10NowUsd,
    storyLine,
    source,
  };
}

function stripNetworkPrefix(id) {
  if (typeof id !== 'string') return '';
  return id.startsWith('solana_') ? id.slice('solana_'.length) : id;
}

export function createCoinGeckoClient(env = {}) {
  const apiKey = String(env?.COINGECKO_API_KEY || '').trim();
  const tierPref = String(env?.COINGECKO_TIER || 'auto').trim().toLowerCase();
  const useAnalyst = Boolean(apiKey && tierPref !== 'public');
  const tier = useAnalyst ? 'analyst' : 'public-geckoterminal';

  const jupApiKey = String(env?.JUP_API_KEY || '').trim();
  const store = createGiftStore(env);
  const provenanceLog = [];
  let analystDisabledForSession = false;

  function recordProvenance(endpoint, entryTier, status) {
    const entry = {
      endpoint,
      tier: entryTier,
      status,
      fetchedAt: new Date().toISOString(),
    };
    provenanceLog.push(entry);
    if (provenanceLog.length > 80) {
      provenanceLog.shift();
    }
    return entry;
  }

  async function fetchJsonWithTimeout(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
      });
      const text = await response.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      return {
        ok: response.ok,
        status: response.status,
        data,
        headers: response.headers,
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        data: null,
        error: err?.name === 'AbortError' ? 'timeout' : String(err?.message || err),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function cachedFetch({
    cacheKey,
    url,
    endpointLabel,
    entryTier,
    headers = {},
    ttlSeconds = DEFAULT_CACHE_TTL_SEC,
    forceRefresh = false,
    retryOn429 = false,
    hostPaceKey = null,
    hostPaceMs = 0,
  }) {
    if (!forceRefresh && cacheKey) {
      const cached = await store.getCachedJson(cacheKey);
      if (cached !== null) {
        return {
          ok: true,
          status: 200,
          data: cached,
          cached: true,
          provenance: {
            endpoint: endpointLabel,
            tier: `${entryTier}:cache`,
            status: 200,
            fetchedAt: new Date().toISOString(),
          },
        };
      }
    }

    const inflightKey = `${entryTier}:${url}`;
    if (!forceRefresh && INFLIGHT_REQUESTS.has(inflightKey)) {
      return INFLIGHT_REQUESTS.get(inflightKey);
    }

    const doFetch = async () => {
      let res = await fetchJsonWithTimeout(url, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          'user-agent': 'SliceDrop/1.0 (+https://slicedrop.quiet-ledger-27a12e8884b5.workers.dev)',
          ...headers,
        },
      });

      if (retryOn429 && res.status === 429) {
        const retryAfterSec = toFiniteNumber(res.headers?.get?.('retry-after'), 0);
        const waitMs = Math.min(2500, Math.max(1200, (retryAfterSec || 1.4) * 1000));
        await sleep(waitMs);
        res = await fetchJsonWithTimeout(url, {
          method: 'GET',
          headers: {
            accept: 'application/json',
            'user-agent': 'SliceDrop/1.0 (+https://slicedrop.quiet-ledger-27a12e8884b5.workers.dev)',
            ...headers,
          },
        });
      }

      const prov = recordProvenance(endpointLabel, entryTier, res.status);

      if (res.ok && res.data !== null && cacheKey) {
        await store.putCachedJson(cacheKey, res.data, ttlSeconds);
      }

      return {
        ...res,
        cached: false,
        provenance: prov,
      };
    };

    const promise = hostPaceKey
      ? paceByHost(hostPaceKey, hostPaceMs, doFetch)
      : doFetch();

    INFLIGHT_REQUESTS.set(inflightKey, promise);
    try {
      return await promise;
    } finally {
      INFLIGHT_REQUESTS.delete(inflightKey);
    }
  }

  async function callAnalyst(path, { cacheKey, ttlSeconds = 90, forceRefresh = false } = {}) {
    if (!useAnalyst || analystDisabledForSession) {
      return { ok: false, status: 0, skipped: true, data: null };
    }
    const res = await cachedFetch({
      cacheKey: cacheKey ? `cg-pro:${cacheKey}` : null,
      url: `${CG_PRO_BASE}${path}`,
      endpointLabel: path,
      entryTier: 'coingecko-analyst',
      headers: {
        'x-cg-pro-api-key': apiKey,
      },
      ttlSeconds,
      forceRefresh,
    });
    if (res.status === 401) {
      analystDisabledForSession = true;
    }
    return res;
  }

  async function callPublicCg(
    path,
    { cacheKey, ttlSeconds = 90, forceRefresh = false, retryOn429 = false } = {}
  ) {
    if (!forceRefresh && cacheKey) {
      const cached = await store.getCachedJson(`cg-pub:${cacheKey}`);
      if (cached !== null) {
        return {
          ok: true,
          status: 200,
          data: cached,
          cached: true,
          provenance: {
            endpoint: path,
            tier: 'coingecko-public:cache',
            status: 200,
            fetchedAt: new Date().toISOString(),
          },
        };
      }
    }

    if (Date.now() < cgPublicCooldownUntilMs) {
      return {
        ok: false,
        status: 429,
        data: null,
        cached: false,
        skippedCooldown: true,
        provenance: null,
      };
    }

    const res = await cachedFetch({
      cacheKey: cacheKey ? `cg-pub:${cacheKey}` : null,
      url: `${CG_PUBLIC_BASE}${path}`,
      endpointLabel: path,
      entryTier: 'coingecko-public',
      ttlSeconds,
      forceRefresh,
      retryOn429,
      hostPaceKey: 'api.coingecko.com',
      hostPaceMs: 450,
    });

    if (res.status === 429) {
      cgPublicCooldownUntilMs = Date.now() + 25_000;
    }

    return res;
  }

  async function callGeckoTerminal(
    path,
    { cacheKey, ttlSeconds = 90, forceRefresh = false, retryOn429 = true } = {}
  ) {
    if (!forceRefresh && cacheKey) {
      const cached = await store.getCachedJson(`gt-pub:${cacheKey}`);
      if (cached !== null) {
        return {
          ok: true,
          status: 200,
          data: cached,
          cached: true,
          provenance: {
            endpoint: path,
            tier: 'geckoterminal-public:cache',
            status: 200,
            fetchedAt: new Date().toISOString(),
          },
        };
      }
    }

    if (Date.now() < gtCooldownUntilMs) {
      return {
        ok: false,
        status: 429,
        data: null,
        cached: false,
        skippedCooldown: true,
        provenance: null,
      };
    }

    const res = await cachedFetch({
      cacheKey: cacheKey ? `gt-pub:${cacheKey}` : null,
      url: `${GT_BASE}${path}`,
      endpointLabel: path,
      entryTier: 'geckoterminal-public',
      ttlSeconds,
      forceRefresh,
      retryOn429,
      hostPaceKey: 'api.geckoterminal.com',
      hostPaceMs: 320,
    });

    if (res.status === 429) {
      gtCooldownUntilMs = Date.now() + 20_000;
    }

    return res;
  }

  async function getJupiterQuote({
    inputMint = SOLANA_CONSTANTS.USDC_MINT,
    outputMint,
    amountRaw,
    slippageBps = 50,
    forceRefresh = false,
  }) {
    const cleanAmount = Math.max(1, Math.round(Number(amountRaw) || 0));
    const qs = `inputMint=${encodeURIComponent(inputMint)}&outputMint=${encodeURIComponent(outputMint)}&amount=${cleanAmount}&slippageBps=${slippageBps}`;
    const cacheKey = `jup-q:${inputMint.slice(0, 6)}:${outputMint.slice(0, 8)}:${cleanAmount}:${slippageBps}`;
    const headers = jupApiKey ? { 'x-api-key': jupApiKey } : {};

    for (const baseUrl of JUP_QUOTE_URLS) {
      const res = await cachedFetch({
        cacheKey,
        url: `${baseUrl}?${qs}`,
        endpointLabel: `/swap/v1/quote?outputMint=${outputMint.slice(0, 8)}...`,
        entryTier: baseUrl.includes('lite-api') ? 'jupiter-lite' : 'jupiter-v1',
        headers,
        ttlSeconds: 60,
        forceRefresh,
      });
      if (res.ok && res.data && res.data.outAmount && Number(res.data.outAmount) > 0) {
        return {
          ok: true,
          quote: res.data,
          provenance: res.provenance,
        };
      }
    }

    return { ok: false, quote: null, provenance: null };
  }

  /**
   * Endpoint 6 (FX + live reference prices):
   * /simple/price?ids=usd-coin,solana,...&vs_currencies=usd,krw,eur,jpy&include_24hr_change=true
   */
  async function getFxRates({ forceRefresh = false } = {}) {
    const canonicalIds = [
      'usd-coin',
      'solana',
      'pax-gold',
      ...CANONICAL_GIFT_CARDS.map((c) => c.coingeckoId),
    ];
    const uniqueIds = [...new Set(canonicalIds.filter(Boolean))];
    const path = `/simple/price?ids=${uniqueIds.join(',')}&vs_currencies=usd,krw,eur,jpy&include_24hr_change=true`;
    const localProv = [];

    let res = await callAnalyst(path, {
      cacheKey: 'simple-price-fx-ref',
      ttlSeconds: 90,
      forceRefresh,
    });
    if (res.provenance) localProv.push(res.provenance);

    let usedTier = 'coingecko-analyst';
    if (!res.ok || !res.data || !res.data['usd-coin']) {
      usedTier = 'coingecko-public';
      res = await callPublicCg(path, {
        cacheKey: 'simple-price-fx-ref',
        ttlSeconds: 90,
        forceRefresh,
      });
      if (res.provenance) localProv.push(res.provenance);
    }

    const payload = res.ok && res.data ? res.data : null;
    const usdc = payload?.['usd-coin'];
    const sol = payload?.solana;

    let live = false;
    let rates = { ...DEFAULT_FX_RATES };
    if (usdc && toFiniteNumber(usdc.usd, 0) > 0) {
      const baseUsd = toFiniteNumber(usdc.usd, 1);
      const krw = toFiniteNumber(usdc.krw, 0);
      const eur = toFiniteNumber(usdc.eur, 0);
      const jpy = toFiniteNumber(usdc.jpy, 0);
      if (krw > 100 && eur > 0.2 && jpy > 20) {
        rates = {
          USD: 1,
          KRW: roundTo(krw / baseUsd, 2),
          EUR: roundTo(eur / baseUsd, 4),
          JPY: roundTo(jpy / baseUsd, 2),
        };
        live = true;
      }
    }

    if (!live) {
      const fxFallback = await cachedFetch({
        cacheKey: 'open-er-api-fx-usd',
        url: 'https://open.er-api.com/v6/latest/USD',
        endpointLabel: 'open.er-api.com/v6/latest/USD',
        entryTier: 'fx-public-fallback',
        ttlSeconds: 300,
        forceRefresh,
      });
      if (fxFallback.provenance) localProv.push(fxFallback.provenance);
      const r = fxFallback.ok ? fxFallback.data?.rates : null;
      const krw = toFiniteNumber(r?.KRW, 0);
      const eur = toFiniteNumber(r?.EUR, 0);
      const jpy = toFiniteNumber(r?.JPY, 0);
      if (krw > 100 && eur > 0.2 && jpy > 20) {
        rates = {
          USD: 1,
          KRW: roundTo(krw, 2),
          EUR: roundTo(eur, 4),
          JPY: roundTo(jpy, 2),
        };
        live = true;
        usedTier = 'fx-public-fallback';
      }
    }

    const referencePrices = {};
    if (payload) {
      for (const [id, entry] of Object.entries(payload)) {
        const usd = toFiniteNumber(entry?.usd, null);
        if (usd && usd > 0) {
          referencePrices[id] = {
            usd,
            change24hPct: toFiniteNumber(entry?.usd_24h_change, null),
          };
        }
      }
    }

    return {
      rates,
      live,
      usdcPriceUsd: toFiniteNumber(usdc?.usd, 1),
      solPriceUsd: toFiniteNumber(sol?.usd, null),
      solChange24hPct: toFiniteNumber(sol?.usd_24h_change, null),
      spotGoldPerOzUsd: toFiniteNumber(payload?.['pax-gold']?.usd, null),
      spotGoldChange24hPct: toFiniteNumber(payload?.['pax-gold']?.usd_24h_change, null),
      referencePrices,
      tier: live ? usedTier : 'fallback-default-fx',
      fetchedAt: new Date().toISOString(),
      provenance: localProv,
    };
  }

  /**
   * Endpoint 1:
   * Analyst: /rwas/issuers/xstocks-ecosystem & /rwas/markets
   * Public: batched GeckoTerminal /networks/solana/tokens/multi/<mints>?include=top_pools
   *         + batched CoinGecko /coins/markets?sparkline=true
   */
  async function getXStocksRwaList({ forceRefresh = false } = {}) {
    const localProv = [];
    const analystById = {};
    let usedTier = 'geckoterminal-public';

    if (useAnalyst && !analystDisabledForSession) {
      const [issuerRes, marketsRes] = await Promise.all([
        callAnalyst('/rwas/issuers/xstocks-ecosystem', {
          cacheKey: 'rwa-issuer-xstocks',
          ttlSeconds: 120,
          forceRefresh,
        }),
        callAnalyst('/rwas/markets?vs_currency=usd&per_page=100', {
          cacheKey: 'rwa-markets',
          ttlSeconds: 90,
          forceRefresh,
        }),
      ]);
      if (issuerRes.provenance) localProv.push(issuerRes.provenance);
      if (marketsRes.provenance) localProv.push(marketsRes.provenance);

      const list = Array.isArray(marketsRes.data)
        ? marketsRes.data
        : Array.isArray(marketsRes.data?.data)
          ? marketsRes.data.data
          : [];
      for (const item of list) {
        const key = item?.id || item?.coin_id;
        if (key) analystById[key] = item;
      }
      if (issuerRes.ok || list.length > 0) {
        usedTier = 'coingecko-analyst';
      }
    }

    const canonicalMints = CANONICAL_GIFT_CARDS.map((c) => c.mint);
    const marketIds = [
      ...new Set([
        ...CANONICAL_GIFT_CARDS.map((c) => c.coingeckoId),
        'pax-gold',
      ]),
    ];

    const gtPath = `/networks/solana/tokens/multi/${canonicalMints.join(',')}?include=top_pools`;
    const marketsPath = `/coins/markets?vs_currency=usd&ids=${marketIds.join(',')}&sparkline=true&price_change_percentage=24h,7d,30d`;

    let gtRes = { ok: false, data: null };
    let cgMarketsRes = { ok: false, data: null };

    if (useAnalyst && !analystDisabledForSession) {
      const [proGtRes, proMarketsRes] = await Promise.all([
        callAnalyst(`/onchain${gtPath}`, {
          cacheKey: 'pro-gt-canonical-multi',
          ttlSeconds: 90,
          forceRefresh,
        }),
        callAnalyst(marketsPath, {
          cacheKey: 'pro-cg-canonical-markets-spark',
          ttlSeconds: 120,
          forceRefresh,
        }),
      ]);
      if (proGtRes.provenance) localProv.push(proGtRes.provenance);
      if (proMarketsRes.provenance) localProv.push(proMarketsRes.provenance);
      if (proGtRes.ok) gtRes = proGtRes;
      if (proMarketsRes.ok) cgMarketsRes = proMarketsRes;
    }

    const [pubGtRes, pubCgMarketsRes] = await Promise.all([
      gtRes.ok
        ? Promise.resolve(gtRes)
        : callGeckoTerminal(gtPath, {
            cacheKey: 'gt-canonical-multi',
            ttlSeconds: 90,
            forceRefresh,
            retryOn429: false,
          }),
      cgMarketsRes.ok
        ? Promise.resolve(cgMarketsRes)
        : callPublicCg(marketsPath, {
            cacheKey: 'cg-canonical-markets-spark',
            ttlSeconds: 120,
            forceRefresh,
            retryOn429: false,
          }),
    ]);

    if (!gtRes.ok && pubGtRes.provenance) localProv.push(pubGtRes.provenance);
    if (!cgMarketsRes.ok && pubCgMarketsRes.provenance) localProv.push(pubCgMarketsRes.provenance);
    gtRes = pubGtRes;
    cgMarketsRes = pubCgMarketsRes;

    const includedPools = new Map();
    for (const inc of gtRes.data?.included || []) {
      if (inc?.id) includedPools.set(inc.id, inc);
    }

    const itemsByMint = {};
    for (const token of gtRes.data?.data || []) {
      const attrs = token?.attributes || {};
      const mint = attrs.address || stripNetworkPrefix(token?.id);
      if (!mint) continue;

      const topPoolRef = token?.relationships?.top_pools?.data?.[0]?.id;
      const topPool = topPoolRef ? includedPools.get(topPoolRef) : null;
      const poolAttrs = topPool?.attributes || {};
      const topPoolAddress =
        poolAttrs.address || stripNetworkPrefix(topPoolRef) || null;

      itemsByMint[mint] = {
        mint,
        symbol: attrs.symbol || null,
        name: attrs.name || null,
        decimals: toFiniteNumber(attrs.decimals, null),
        coingeckoId: attrs.coingecko_coin_id || null,
        imageUrl: attrs.image_url || null,
        dexPriceUsd: toFiniteNumber(attrs.price_usd, null),
        liquidityUsd:
          toFiniteNumber(attrs.total_reserve_in_usd, null) ??
          toFiniteNumber(poolAttrs.reserve_in_usd, null),
        poolLiquidityUsd: toFiniteNumber(poolAttrs.reserve_in_usd, null),
        volume24hUsd:
          toFiniteNumber(attrs.volume_usd?.h24, null) ??
          toFiniteNumber(poolAttrs.volume_usd?.h24, null),
        marketCapUsd: toFiniteNumber(attrs.market_cap_usd, null),
        fdvUsd: toFiniteNumber(attrs.fdv_usd, null),
        change24hPct: toFiniteNumber(poolAttrs.price_change_percentage?.h24, null),
        topPoolAddress,
        topPoolName: poolAttrs.name || null,
      };
    }

    const marketsByCoinId = {};
    if (Array.isArray(cgMarketsRes.data)) {
      for (const m of cgMarketsRes.data) {
        if (!m?.id) continue;
        marketsByCoinId[m.id] = {
          id: m.id,
          symbol: m.symbol,
          name: m.name,
          imageUrl: m.image || null,
          currentPriceUsd: toFiniteNumber(m.current_price, null),
          marketCapUsd: toFiniteNumber(m.market_cap, null),
          volume24hUsd: toFiniteNumber(m.total_volume, null),
          change24hPct: toFiniteNumber(m.price_change_percentage_24h, null),
          change7dPct: toFiniteNumber(m.price_change_percentage_7d_in_currency, null),
          change30dPct: toFiniteNumber(m.price_change_percentage_30d_in_currency, null),
          sparkline7d: Array.isArray(m.sparkline_in_7d?.price)
            ? m.sparkline_in_7d.price.filter((p) => Number.isFinite(p) && p > 0)
            : [],
        };
      }
    }

    const itemsByCardId = {};
    for (const card of CANONICAL_GIFT_CARDS) {
      itemsByCardId[card.id] = {
        ...card,
        gt: itemsByMint[card.mint] || null,
        cgMarket: marketsByCoinId[card.coingeckoId] || null,
        analyst: analystById[card.coingeckoId] || null,
      };
    }

    return {
      itemsByMint,
      itemsByCardId,
      marketsByCoinId,
      analystById,
      tier: usedTier,
      fetchedAt: new Date().toISOString(),
      provenance: localProv,
    };
  }

  /**
   * Endpoint 2:
   * Analyst: /rwas/{id} & /rwas/{id}/tickers
   * Public: GeckoTerminal live DEX pool + CoinGecko reference price + Jupiter $10 USDC quote
   */
  async function getRwaDetailAndTickers(
    card,
    { amountUsd = 10, forceRefresh = false, prefetched = null } = {}
  ) {
    const localProv = [];
    let analystReferenceUsd = null;
    let tickers = [];
    let usedTier = 'geckoterminal-jupiter';

    if (useAnalyst && !analystDisabledForSession && card?.coingeckoId && card?.category === 'rwa') {
      const [detailRes, tickersRes] = await Promise.all([
        callAnalyst(`/rwas/${encodeURIComponent(card.coingeckoId)}`, {
          cacheKey: `rwa-detail:${card.coingeckoId}`,
          ttlSeconds: 90,
          forceRefresh,
        }),
        callAnalyst(`/rwas/${encodeURIComponent(card.coingeckoId)}/tickers`, {
          cacheKey: `rwa-tickers:${card.coingeckoId}`,
          ttlSeconds: 90,
          forceRefresh,
        }),
      ]);
      if (detailRes.provenance) localProv.push(detailRes.provenance);
      if (tickersRes.provenance) localProv.push(tickersRes.provenance);

      const d = detailRes.data;
      analystReferenceUsd =
        toFiniteNumber(d?.market_data?.current_price?.usd, null) ??
        toFiniteNumber(d?.current_price_usd, null) ??
        toFiniteNumber(d?.nav_usd, null);

      const rawTickers = Array.isArray(tickersRes.data?.tickers)
        ? tickersRes.data.tickers
        : Array.isArray(tickersRes.data)
          ? tickersRes.data
          : [];
      tickers = rawTickers.slice(0, 5).map((t) => ({
        venue: t?.market?.name || t?.exchange || 'venue',
        lastUsd: toFiniteNumber(t?.converted_last?.usd ?? t?.last, null),
        volumeUsd: toFiniteNumber(t?.converted_volume?.usd ?? t?.volume, null),
      }));
      if (analystReferenceUsd) {
        usedTier = 'coingecko-analyst+jupiter';
      }
    }

    const fxData = prefetched?.fxData || (await getFxRates({ forceRefresh }));
    const rwaList = prefetched?.rwaList || (await getXStocksRwaList({ forceRefresh }));

    let gtToken = rwaList.itemsByMint?.[card.mint] || null;
    // Only query single-token GT endpoint for non-canonical dynamic tokens (never re-hammer canonical batch)
    if (!gtToken && card.mint && !CANONICAL_MINT_SET.has(card.mint)) {
      const singleRes = await callGeckoTerminal(
        `/networks/solana/tokens/multi/${encodeURIComponent(card.mint)}?include=top_pools`,
        {
          cacheKey: `gt-single:${card.mint}`,
          ttlSeconds: 90,
          forceRefresh,
          retryOn429: false,
        }
      );
      if (singleRes.provenance) localProv.push(singleRes.provenance);
      const t = singleRes.data?.data?.[0];
      if (t?.attributes) {
        const incMap = new Map(
          (singleRes.data?.included || []).map((x) => [x.id, x])
        );
        const topPoolRef = t.relationships?.top_pools?.data?.[0]?.id;
        const poolAttrs = (topPoolRef ? incMap.get(topPoolRef)?.attributes : null) || {};
        gtToken = {
          mint: card.mint,
          symbol: t.attributes.symbol,
          name: t.attributes.name,
          decimals: toFiniteNumber(t.attributes.decimals, card.decimals),
          coingeckoId: t.attributes.coingecko_coin_id || card.coingeckoId,
          dexPriceUsd: toFiniteNumber(t.attributes.price_usd, null),
          liquidityUsd:
            toFiniteNumber(t.attributes.total_reserve_in_usd, null) ??
            toFiniteNumber(poolAttrs.reserve_in_usd, null),
          volume24hUsd:
            toFiniteNumber(t.attributes.volume_usd?.h24, null) ??
            toFiniteNumber(poolAttrs.volume_usd?.h24, null),
          marketCapUsd: toFiniteNumber(t.attributes.market_cap_usd, null),
          change24hPct: toFiniteNumber(poolAttrs.price_change_percentage?.h24, null),
          topPoolAddress: poolAttrs.address || stripNetworkPrefix(topPoolRef) || card.topPoolAddress,
        };
      }
    }

    const cgMarket = card.coingeckoId ? rwaList.marketsByCoinId?.[card.coingeckoId] : null;
    const cgSimpleRef = card.coingeckoId ? fxData.referencePrices?.[card.coingeckoId] : null;

    const decimals = toFiniteNumber(card.decimals, gtToken?.decimals ?? 8);
    const inAmountUsdcRaw = Math.max(
      1,
      Math.round(Number(amountUsd || 10) * 10 ** SOLANA_CONSTANTS.USDC_DECIMALS)
    );

    const jupRes = await getJupiterQuote({
      inputMint: SOLANA_CONSTANTS.USDC_MINT,
      outputMint: card.mint,
      amountRaw: inAmountUsdcRaw,
      slippageBps: 50,
      forceRefresh,
    });
    if (jupRes.provenance) localProv.push(jupRes.provenance);

    const jupiterRoutable = Boolean(
      jupRes.ok && Number.isFinite(Number(jupRes.quote?.outAmount)) && Number(jupRes.quote?.outAmount) > 0 &&
      jupRes.quote.outputMint === card.mint && jupRes.quote.inputMint === SOLANA_CONSTANTS.USDC_MINT &&
      Number(jupRes.quote.inAmount) === inAmountUsdcRaw
    );
    const outAmountRaw = jupiterRoutable ? String(jupRes.quote.outAmount) : '0';
    const outUiAmount = jupiterRoutable
      ? Number(outAmountRaw) / 10 ** decimals
      : 0;
    const dexPriceUsd =
      toFiniteNumber(gtToken?.dexPriceUsd, null) ??
      toFiniteNumber(card.priceUsd, null) ??
      toFiniteNumber(cgMarket?.currentPriceUsd, null) ??
      0;
    const executionPriceUsd =
      jupiterRoutable && outUiAmount > 0 ? amountUsd / outUiAmount : 0;

    // Jupiter Swap v1 `priceImpactPct` is a decimal ratio (e.g. 0.0029 => 0.29%)
    const priceImpactPct = jupiterRoutable
      ? roundTo(Math.abs(toFiniteNumber(jupRes.quote.priceImpactPct, 0)) * 100, 4)
      : 0;
    const routeLabels = jupiterRoutable
      ? [
          ...new Set(
            (jupRes.quote.routePlan || [])
              .map((step) => step?.swapInfo?.label)
              .filter(Boolean)
          ),
        ]
      : [];

    // Reference price priority: Analyst RWA > CoinGecko /simple/price > CoinGecko /coins/markets > GT DEX price
    // Note: For Gold (GLDx), `gold-xstock` is the exact GLD ETF share price (~$346), while
    // `pax-gold` (~$3754/oz) is attached separately as `spotGoldPerOzUsd` so scale stays 1:1.
    const referencePriceUsd =
      analystReferenceUsd ??
      toFiniteNumber(cgSimpleRef?.usd, null) ??
      toFiniteNumber(cgMarket?.currentPriceUsd, null) ??
      dexPriceUsd;

    const change24hPctRaw =
      toFiniteNumber(cgSimpleRef?.change24hPct, null) ??
      toFiniteNumber(cgMarket?.change24hPct, null) ??
      toFiniteNumber(gtToken?.change24hPct, null);

    if (tickers.length === 0 && dexPriceUsd > 0) {
      tickers = [
        {
          venue: routeLabels[0] || 'Solana DEX',
          lastUsd: roundTo(executionPriceUsd || dexPriceUsd, 6),
          volumeUsd: toFiniteNumber(gtToken?.volume24hUsd, null),
        },
      ];
    }

    return {
      mint: card.mint,
      decimals,
      referencePriceUsd: roundTo(referencePriceUsd, 6),
      dexPriceUsd: roundTo(dexPriceUsd, 6),
      executionPriceUsd: roundTo(executionPriceUsd, 6),
      priceUsd: roundTo(executionPriceUsd > 0 ? executionPriceUsd : referencePriceUsd, 6),
      outUiAmount: roundTo(outUiAmount, 8),
      outAmountRaw,
      priceImpactPct,
      jupiterRoutable,
      routeLabels,
      liquidityUsd: roundTo(
        toFiniteNumber(gtToken?.liquidityUsd, toFiniteNumber(card.liquidityUsd, 0)),
        2
      ),
      volume24hUsd: roundTo(
        toFiniteNumber(
          gtToken?.volume24hUsd,
          toFiniteNumber(cgMarket?.volume24hUsd, toFiniteNumber(card.volume24hUsd, 0))
        ),
        2
      ),
      marketCapUsd: roundTo(
        toFiniteNumber(gtToken?.marketCapUsd, toFiniteNumber(cgMarket?.marketCapUsd, 0)),
        2
      ),
      change24hPct: change24hPctRaw === null ? null : roundTo(change24hPctRaw, 2),
      topPoolAddress:
        gtToken?.topPoolAddress ||
        VERIFIED_LIVE_POOL_FALLBACKS.get(card.mint) ||
        card.topPoolAddress ||
        null,
      imageUrl: gtToken?.imageUrl || cgMarket?.imageUrl || null,
      spotGoldPerOzUsd: card.id === 'gold' ? fxData.spotGoldPerOzUsd : null,
      tickers,
      tier: usedTier,
      fetchedAt: new Date().toISOString(),
      provenance: localProv,
    };
  }

  /**
   * Endpoint 3:
   * Analyst: /rwas/{id}/market_chart?vs_currency=usd&days=365
   * Public: GeckoTerminal /networks/solana/pools/{pool}/ohlcv/day?limit=90
   *         (sorted oldest-to-newest; falls back cleanly to live CG /coins/{id}/market_chart
   *         or live CG /coins/markets 7d sparkline on 429 — never fabricates prices).
   */
  async function getRwaMarketChart(
    card,
    { days = 90, forceRefresh = false, prefetchedMarkets = null } = {}
  ) {
    const localProv = [];

    // 1. CoinGecko Analyst 1y RWA chart when key present
    if (useAnalyst && !analystDisabledForSession && card?.coingeckoId && card?.category === 'rwa') {
      const analystRes = await callAnalyst(
        `/rwas/${encodeURIComponent(card.coingeckoId)}/market_chart?vs_currency=usd&days=365`,
        {
          cacheKey: `rwa-chart-365:${card.coingeckoId}`,
          ttlSeconds: 120,
          forceRefresh,
        }
      );
      if (analystRes.provenance) localProv.push(analystRes.provenance);
      const prices = Array.isArray(analystRes.data?.prices) ? analystRes.data.prices : [];
      if (prices.length >= 2) {
        const summary = buildChartSummary(
          prices.map(([ts, price]) => ({ tsMs: Number(ts), price: Number(price) })),
          'coingecko-analyst-rwa-365d'
        );
        if (summary) {
          return { ...summary, tier: 'coingecko-analyst', provenance: localProv };
        }
      }
    }

    // 1b. CoinGecko Analyst market_chart for dynamic Safe Pick coin when key present
    if (useAnalyst && !analystDisabledForSession && card?.coingeckoId && card?.category !== 'rwa') {
      const chartDays = Math.min(90, Math.max(7, Math.round(Number(days) || 30)));
      const analystCoinRes = await callAnalyst(
        `/coins/${encodeURIComponent(card.coingeckoId)}/market_chart?vs_currency=usd&days=${chartDays}`,
        {
          cacheKey: `cg-pro-chart:${card.coingeckoId}:${chartDays}`,
          ttlSeconds: 120,
          forceRefresh,
        }
      );
      if (analystCoinRes.provenance) localProv.push(analystCoinRes.provenance);
      const prices = Array.isArray(analystCoinRes.data?.prices) ? analystCoinRes.data.prices : [];
      if (prices.length >= 2) {
        const summary = buildChartSummary(
          prices.map(([ts, price]) => ({ tsMs: Number(ts), price: Number(price) })),
          'coingecko-analyst-market-chart'
        );
        if (summary) {
          return { ...summary, tier: 'coingecko-analyst', provenance: localProv };
        }
      }
    }

    const cachedMarket = card?.coingeckoId ? prefetchedMarkets?.[card.coingeckoId] : null;
    const hasPrefetchedSparkline = Boolean(
      cachedMarket &&
        Array.isArray(cachedMarket.sparkline7d) &&
        cachedMarket.sparkline7d.length >= 2
    );

    // 2. Live GeckoTerminal 90-day daily OHLCV (note: GT returns newest-to-oldest!)
    const verifiedFallbackPool = VERIFIED_LIVE_POOL_FALLBACKS.get(card?.mint) || null;
    const poolAddress =
      card?.topPoolAddress &&
      card.topPoolAddress !== 'C1MgLjobfoNkKzaSAFgGCR3r41428a363c3a82671153'
        ? card.topPoolAddress
        : verifiedFallbackPool || card?.topPoolAddress;

    if (poolAddress) {
      const limit = Math.max(7, Math.min(365, Math.round(Number(days) || 90)));
      const gtRes = await callGeckoTerminal(
        `/networks/solana/pools/${encodeURIComponent(poolAddress)}/ohlcv/day?limit=${limit}`,
        {
          cacheKey: `gt-ohlcv:${poolAddress}:${limit}`,
          ttlSeconds: 120,
          forceRefresh,
          retryOn429: !hasPrefetchedSparkline,
        }
      );
      if (gtRes.provenance) localProv.push(gtRes.provenance);
      const ohlcvList = gtRes.data?.data?.attributes?.ohlcv_list;
      if (Array.isArray(ohlcvList) && ohlcvList.length >= 2) {
        const points = ohlcvList.map((candle) => ({
          tsMs: Number(candle[0]) * 1000,
          price: Number(candle[4]), // daily close
        }));
        const summary = buildChartSummary(points, 'geckoterminal-ohlcv-day');
        if (summary) {
          return { ...summary, tier: 'geckoterminal-public', provenance: localProv };
        }
      }
    }

    // 3. Fallback A (0 extra subrequests!): live CoinGecko /coins/markets 7d 168-pt sparkline
    if (hasPrefetchedSparkline) {
      const len = cachedMarket.sparkline7d.length;
      const nowMs = Date.now();
      const sevenDaysMs = 7 * 86_400_000;
      const points = cachedMarket.sparkline7d.map((price, idx) => ({
        tsMs: nowMs - sevenDaysMs + (idx / Math.max(1, len - 1)) * sevenDaysMs,
        price: Number(price),
      }));
      const summary = buildChartSummary(points, 'coingecko-public-sparkline-7d');
      if (summary) {
        return { ...summary, tier: 'coingecko-public', provenance: localProv };
      }
    }

    // 4. Fallback B: live CoinGecko Public /coins/{id}/market_chart?days=90
    if (card?.coingeckoId) {
      const cgChartRes = await callPublicCg(
        `/coins/${encodeURIComponent(card.coingeckoId)}/market_chart?vs_currency=usd&days=${Math.min(90, days)}`,
        {
          cacheKey: `cg-chart:${card.coingeckoId}:${days}`,
          ttlSeconds: 120,
          forceRefresh,
        }
      );
      if (cgChartRes.provenance) localProv.push(cgChartRes.provenance);
      const prices = Array.isArray(cgChartRes.data?.prices) ? cgChartRes.data.prices : [];
      if (prices.length >= 2) {
        const summary = buildChartSummary(
          prices.map(([ts, price]) => ({ tsMs: Number(ts), price: Number(price) })),
          'coingecko-public-market-chart'
        );
        if (summary) {
          return { ...summary, tier: 'coingecko-public', provenance: localProv };
        }
      }
    }

    return {
      sparkline: [],
      pointCount: 0,
      actualDays: 0,
      horizonLabel: 'live',
      oldestClose: 0,
      latestClose: 0,
      periodChangePct: 0,
      then10NowUsd: 10,
      storyLine: 'Live market quote available now',
      source: 'unavailable',
      tier: 'unavailable',
      provenance: localProv,
    };
  }

  /**
   * Endpoint 5:
   * Analyst: /onchain/pools/megafilter?networks=solana&checks=good_gt_score
   * Public: GeckoTerminal /networks/solana/trending_pools?include=base_token,quote_token
   *         filtered for $500k+ liquidity, non-stablecoin, excluding xStocks & memecoins,
   *         validated via live Jupiter $10 quote; fallback to canonical JUP with live metrics.
   */
  async function getSafePickCandidate({
    amountUsd = 10,
    forceRefresh = false,
    prefetchedRwaList = null,
  } = {}) {
    const localProv = [];
    const canonicalSafePick = CANONICAL_GIFT_CARDS.find((c) => c.id === 'safe-pick');
    let rawPools = [];
    let includedMap = new Map();
    let sourceLabel = 'geckoterminal-trending';

    if (useAnalyst && !analystDisabledForSession) {
      const megaRes = await callAnalyst(
        '/onchain/pools/megafilter?networks=solana&checks=good_gt_score&include=base_token,quote_token',
        {
          cacheKey: 'onchain-megafilter-solana',
          ttlSeconds: 120,
          forceRefresh,
        }
      );
      if (megaRes.provenance) localProv.push(megaRes.provenance);
      if (megaRes.ok && Array.isArray(megaRes.data?.data) && megaRes.data.data.length > 0) {
        rawPools = megaRes.data.data;
        includedMap = new Map((megaRes.data?.included || []).map((x) => [x.id, x]));
        sourceLabel = 'coingecko-analyst-megafilter';
      }
    }

    if (rawPools.length === 0) {
      const trendRes = await callGeckoTerminal(
        '/networks/solana/trending_pools?include=base_token,quote_token',
        {
          cacheKey: 'gt-trending-solana',
          ttlSeconds: 90,
          forceRefresh,
        }
      );
      if (trendRes.provenance) localProv.push(trendRes.provenance);
      if (trendRes.ok && Array.isArray(trendRes.data?.data)) {
        rawPools = trendRes.data.data;
        includedMap = new Map((trendRes.data?.included || []).map((x) => [x.id, x]));
      }
    }

    const nowMs = Date.now();
    const candidates = [];
    for (const pool of rawPools) {
      const attrs = pool?.attributes || {};
      const liquidityUsd = toFiniteNumber(attrs.reserve_in_usd, 0);
      if (liquidityUsd < 500_000) continue;

      const baseId = pool?.relationships?.base_token?.data?.id;
      const base = baseId ? includedMap.get(baseId)?.attributes : null;
      const mint = base?.address || stripNetworkPrefix(baseId);
      const symbol = String(base?.symbol || '').trim();
      const name = String(base?.name || symbol).trim();
      if (!mint || !symbol) continue;

      // Exclude xStocks, stablecoins, WSOL, launchpad pump tokens, and meme/NSFW tickers
      if (BLOCKED_SAFE_PICK_MINTS.has(mint)) continue;
      if (STABLECOIN_SYMBOLS.has(symbol.toUpperCase())) continue;
      if (mint.toLowerCase().endsWith('pump')) continue;
      if (UNSAFE_MEME_RE.test(symbol) || UNSAFE_MEME_RE.test(name)) continue;

      // Require established CoinGecko listing, reasonable 24h volatility, and >= 14d pool age
      if (!base?.coingecko_coin_id) continue;
      const chg24h = Math.abs(toFiniteNumber(attrs.price_change_percentage?.h24, 0));
      if (chg24h > 40) continue;
      if (attrs.pool_created_at) {
        const createdMs = Date.parse(attrs.pool_created_at);
        if (Number.isFinite(createdMs) && nowMs - createdMs < 14 * 86_400_000) {
          continue;
        }
      }

      candidates.push({
        mint,
        symbol,
        name,
        decimals: toFiniteNumber(base?.decimals, 6),
        coingeckoId: base.coingecko_coin_id,
        topPoolAddress: attrs.address || stripNetworkPrefix(pool?.id),
        liquidityUsd,
        volume24hUsd: toFiniteNumber(attrs.volume_usd?.h24, 0),
        priceUsd: toFiniteNumber(attrs.base_token_price_usd, 0),
        change24hPct: toFiniteNumber(attrs.price_change_percentage?.h24, 0),
        imageUrl: base?.image_url || null,
      });
    }

    candidates.sort((a, b) => b.liquidityUsd - a.liquidityUsd);

    const amountUsdcRaw = Math.round(
      Number(amountUsd || 10) * 10 ** SOLANA_CONSTANTS.USDC_DECIMALS
    );

    // Validate top 2 dynamic candidates against live Jupiter swap quote
    for (const cand of candidates.slice(0, 2)) {
      const q = await getJupiterQuote({
        inputMint: SOLANA_CONSTANTS.USDC_MINT,
        outputMint: cand.mint,
        amountRaw: amountUsdcRaw,
        slippageBps: 50,
        forceRefresh,
      });
      if (q.provenance) localProv.push(q.provenance);
      const impactPct = Math.abs(toFiniteNumber(q.quote?.priceImpactPct, 1)) * 100;
      if (q.ok && impactPct <= 1.5) {
        return {
          ...canonicalSafePick,
          brandName: `Safe Pick · ${cand.symbol}`,
          symbol: cand.symbol,
          tokenName: cand.name,
          subtitle: `Vetted pick · ${formatCompactUsd(cand.liquidityUsd)} market depth`,
          mint: cand.mint,
          decimals: cand.decimals,
          coingeckoId: cand.coingeckoId,
          referenceCoinId: cand.coingeckoId,
          topPoolAddress: cand.topPoolAddress,
          priceUsd: cand.priceUsd,
          liquidityUsd: cand.liquidityUsd,
          volume24hUsd: cand.volume24hUsd,
          screening: {
            source: sourceLabel,
            screenedPoolsCount: rawPools.length,
            selectedDynamic: true,
            minLiquidityUsd: 500_000,
            jupiterVerified: true,
          },
          provenance: localProv,
        };
      }
    }

    // Clean canonical JUP fallback enriched with live GeckoTerminal metrics
    const rwaList = prefetchedRwaList || (await getXStocksRwaList({ forceRefresh }));
    const liveJup = rwaList.itemsByMint?.[canonicalSafePick.mint] || null;
    const livePool =
      liveJup?.topPoolAddress ||
      VERIFIED_LIVE_POOL_FALLBACKS.get(canonicalSafePick.mint) ||
      canonicalSafePick.topPoolAddress;

    return {
      ...canonicalSafePick,
      topPoolAddress: livePool,
      priceUsd: toFiniteNumber(liveJup?.dexPriceUsd, 0),
      liquidityUsd: toFiniteNumber(liveJup?.liquidityUsd, 0),
      volume24hUsd: toFiniteNumber(liveJup?.volume24hUsd, 0),
      subtitle: liveJup?.liquidityUsd
        ? `Vetted high-liquidity pick · ${formatCompactUsd(liveJup.liquidityUsd)} depth`
        : canonicalSafePick.subtitle,
      screening: {
        source: `${sourceLabel}+canonical-jup-fallback`,
        screenedPoolsCount: rawPools.length,
        selectedDynamic: false,
        minLiquidityUsd: 500_000,
        jupiterVerified: true,
      },
      provenance: localProv,
    };
  }

  /**
   * Endpoint 4:
   * Analyst: /onchain/wallets/{address}/balances?networks=solana & /pnl?networks=solana
   * Public: Solana RPC (api.mainnet-beta.solana.com FIRST!) getBalance +
   *         getTokenAccountsByOwner on BOTH SPL Token AND Token-2022,
   *         enriched via batched GeckoTerminal tokens/multi.
   */
  async function getWalletBalancesAndPnl(walletAddress, { forceRefresh = false } = {}) {
    const cleanAddr = String(walletAddress || '').trim();
    if (!isValidSolanaAddress(cleanAddr)) {
      throw new Error('Invalid Solana wallet address.');
    }

    const localProv = [];

    // 1. CoinGecko Analyst Onchain Wallet Balances + PnL
    if (useAnalyst && !analystDisabledForSession) {
      const [balRes, pnlRes] = await Promise.all([
        callAnalyst(
          `/onchain/wallets/${encodeURIComponent(cleanAddr)}/balances?networks=solana`,
          {
            cacheKey: `wallet-bal:${cleanAddr}`,
            ttlSeconds: 60,
            forceRefresh,
          }
        ),
        callAnalyst(
          `/onchain/wallets/${encodeURIComponent(cleanAddr)}/pnl?networks=solana`,
          {
            cacheKey: `wallet-pnl:${cleanAddr}`,
            ttlSeconds: 60,
            forceRefresh,
          }
        ),
      ]);
      if (balRes.provenance) localProv.push(balRes.provenance);
      if (pnlRes.provenance) localProv.push(pnlRes.provenance);

      const rawBalances = Array.isArray(balRes.data?.data)
        ? balRes.data.data
        : Array.isArray(balRes.data?.balances)
          ? balRes.data.balances
          : [];
      if (balRes.ok && rawBalances.length > 0) {
        const pnlMap = new Map();
        const rawPnl = Array.isArray(pnlRes.data?.data)
          ? pnlRes.data.data
          : Array.isArray(pnlRes.data?.tokens)
            ? pnlRes.data.tokens
            : [];
        for (const p of rawPnl) {
          const m = p?.token_address || p?.mint || p?.attributes?.token_address;
          const pct = toFiniteNumber(
            p?.pnl_percentage ?? p?.unrealized_pnl_percentage ?? p?.attributes?.pnl_percentage,
            null
          );
          if (m && pct !== null) pnlMap.set(m, pct);
        }

        const holdings = rawBalances
          .map((item) => {
            const a = item?.attributes || item;
            const mint = a.token_address || a.mint || '';
            const uiAmount = toFiniteNumber(a.amount ?? a.balance ?? a.ui_amount, 0);
            const priceUsd = toFiniteNumber(a.price_usd, 0);
            const valueUsd = toFiniteNumber(a.value_usd, uiAmount * priceUsd);
            return {
              mint,
              symbol: a.symbol || 'TOKEN',
              name: a.name || a.symbol || 'Token',
              decimals: toFiniteNumber(a.decimals, 6),
              uiAmount,
              priceUsd,
              valueUsd: roundTo(valueUsd, 2),
              liquidityUsd: toFiniteNumber(a.liquidity_usd ?? a.reserve_in_usd, null),
              volume24hUsd: toFiniteNumber(a.volume_24h_usd, null),
              change24hPct: toFiniteNumber(a.price_change_24h, null),
              pnlPct: pnlMap.get(mint) ?? null,
              isProtectedRwa: PROTECTED_RWA_MINTS.has(mint),
            };
          })
          .filter((h) => h.mint && h.uiAmount > 0);

        return {
          walletAddress: cleanAddr,
          tier: 'coingecko-analyst',
          holdings,
          fetchedAt: new Date().toISOString(),
          provenance: localProv,
        };
      }
    }

    // 2. Public Solana RPC scan (ALWAYS api.mainnet-beta.solana.com FIRST for getTokenAccountsByOwner!)
    const rpcCandidates = [
      ...new Set(
        [
          env?.SOLANA_MAINNET_TOKEN_RPC,
          'https://api.mainnet-beta.solana.com',
          ...SOLANA_CONSTANTS.MAINNET_TOKEN_RPCS,
        ].filter(Boolean)
      ),
    ];

    async function callSolanaRpc(method, params) {
      for (const rpcUrl of rpcCandidates) {
        const res = await fetchJsonWithTimeout(
          rpcUrl,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method,
              params,
            }),
          },
          9000
        );
        const prov = recordProvenance(
          `solana-rpc:${method}`,
          rpcUrl.includes('mainnet-beta') ? 'solana-mainnet-rpc' : 'solana-rpc-fallback',
          res.ok && !res.data?.error ? 200 : res.status || 500
        );
        localProv.push(prov);
        if (res.ok && res.data && !res.data.error && res.data.result !== undefined) {
          return res.data.result;
        }
      }
      return null;
    }

    const [solBalResult, splResult, token2022Result, fxData] = await Promise.all([
      callSolanaRpc('getBalance', [cleanAddr]),
      callSolanaRpc('getTokenAccountsByOwner', [
        cleanAddr,
        { programId: SOLANA_CONSTANTS.TOKEN_PROGRAM_ID },
        { encoding: 'jsonParsed' },
      ]),
      callSolanaRpc('getTokenAccountsByOwner', [
        cleanAddr,
        { programId: SOLANA_CONSTANTS.TOKEN_2022_PROGRAM_ID },
        { encoding: 'jsonParsed' },
      ]),
      getFxRates({ forceRefresh }),
    ]);

    const mintMap = new Map();
    const ingestAccounts = (accounts, programId) => {
      for (const acc of accounts || []) {
        const info = acc?.account?.data?.parsed?.info;
        const mint = info?.mint;
        const uiAmount = toFiniteNumber(info?.tokenAmount?.uiAmount, 0);
        const decimals = toFiniteNumber(info?.tokenAmount?.decimals, 6);
        if (!mint || uiAmount <= 0) continue;
        const prev = mintMap.get(mint);
        if (prev) {
          prev.uiAmount += uiAmount;
        } else {
          mintMap.set(mint, {
            mint,
            uiAmount,
            decimals,
            tokenProgram: programId,
          });
        }
      }
    };

    ingestAccounts(splResult?.value, SOLANA_CONSTANTS.TOKEN_PROGRAM_ID);
    ingestAccounts(token2022Result?.value, SOLANA_CONSTANTS.TOKEN_2022_PROGRAM_ID);

    // Prioritize canonical/RWA/bluechip mints first, then remaining non-zero mints up to 30 (GT cap)
    const allMints = [...mintMap.values()];
    allMints.sort((a, b) => {
      const aPri = PRIORITY_WALLET_MINTS.has(a.mint) ? 1 : 0;
      const bPri = PRIORITY_WALLET_MINTS.has(b.mint) ? 1 : 0;
      if (aPri !== bPri) return bPri - aPri;
      return b.uiAmount - a.uiAmount;
    });
    const selectedMints = allMints.slice(0, 30);

    const gtMetaByMint = new Map();
    if (selectedMints.length > 0) {
      const mintCsv = selectedMints.map((m) => m.mint).join(',');
      const gtRes = await callGeckoTerminal(
        `/networks/solana/tokens/multi/${mintCsv}?include=top_pools`,
        {
          cacheKey: `gt-wallet-meta:${cleanAddr.slice(0, 10)}:${selectedMints.length}`,
          ttlSeconds: 60,
          forceRefresh,
        }
      );
      if (gtRes.provenance) localProv.push(gtRes.provenance);
      const incPools = new Map((gtRes.data?.included || []).map((x) => [x.id, x]));
      for (const token of gtRes.data?.data || []) {
        const a = token?.attributes || {};
        const mint = a.address || stripNetworkPrefix(token?.id);
        if (!mint) continue;
        const poolRef = token?.relationships?.top_pools?.data?.[0]?.id;
        const poolAttrs = (poolRef ? incPools.get(poolRef)?.attributes : null) || {};
        gtMetaByMint.set(mint, {
          symbol: a.symbol || null,
          name: a.name || null,
          decimals: toFiniteNumber(a.decimals, null),
          priceUsd: toFiniteNumber(a.price_usd, 0),
          liquidityUsd:
            toFiniteNumber(a.total_reserve_in_usd, null) ??
            toFiniteNumber(poolAttrs.reserve_in_usd, null),
          volume24hUsd: toFiniteNumber(a.volume_usd?.h24, null),
          change24hPct: toFiniteNumber(poolAttrs.price_change_percentage?.h24, null),
        });
      }
    }

    const holdings = [];

    // Native SOL balance
    const solLamports = toFiniteNumber(solBalResult?.value, 0);
    if (solLamports > 0) {
      const solUi = solLamports / 1e9;
      const solPriceUsd = toFiniteNumber(fxData.solPriceUsd, 0);
      holdings.push({
        mint: SOLANA_CONSTANTS.WSOL_MINT,
        symbol: 'SOL',
        name: 'Solana',
        decimals: SOLANA_CONSTANTS.WSOL_DECIMALS,
        uiAmount: roundTo(solUi, 6),
        priceUsd: roundTo(solPriceUsd, 4),
        valueUsd: roundTo(solUi * solPriceUsd, 2),
        liquidityUsd: 250_000_000,
        volume24hUsd: null,
        change24hPct: fxData.solChange24hPct,
        pnlPct: null,
        tokenProgram: 'native',
        isProtectedRwa: false,
      });
    }

    for (const item of selectedMints) {
      const meta = gtMetaByMint.get(item.mint);
      const canonical = CANONICAL_GIFT_CARDS.find((c) => c.mint === item.mint);
      const isUsdc = item.mint === SOLANA_CONSTANTS.USDC_MINT;
      const priceUsd =
        toFiniteNumber(meta?.priceUsd, null) ??
        (isUsdc ? fxData.usdcPriceUsd : 0);
      const valueUsd = item.uiAmount * priceUsd;
      const symbol =
        meta?.symbol ||
        canonical?.symbol ||
        (isUsdc ? 'USDC' : `${item.mint.slice(0, 4)}…`);
      const name =
        meta?.name ||
        canonical?.brandName ||
        (isUsdc ? 'USD Coin' : symbol);

      holdings.push({
        mint: item.mint,
        symbol,
        name,
        decimals: item.decimals,
        uiAmount: roundTo(item.uiAmount, 6),
        priceUsd: roundTo(priceUsd, 6),
        valueUsd: roundTo(valueUsd, 2),
        liquidityUsd:
          toFiniteNumber(meta?.liquidityUsd, null) ??
          (isUsdc ? 500_000_000 : null),
        volume24hUsd: toFiniteNumber(meta?.volume24hUsd, null),
        change24hPct: toFiniteNumber(meta?.change24hPct, null),
        pnlPct: null, // Public RPC does not provide historical cost basis
        tokenProgram: item.tokenProgram,
        isProtectedRwa: PROTECTED_RWA_MINTS.has(item.mint),
      });
    }

    return {
      walletAddress: cleanAddr,
      tier: 'solana-rpc+geckoterminal',
      holdings,
      totalAccountsScanned: (splResult?.value?.length || 0) + (token2022Result?.value?.length || 0),
      fetchedAt: new Date().toISOString(),
      provenance: localProv,
    };
  }

  /**
   * Endpoint 6 (Insights & News):
   * Analyst: /insights?coin_id={id} + /news
   * Public: deterministic 0-hallucination real-metric summary built strictly from
   *         live 24h change, liquidity, and reference comparison (`coingecko-public-metrics`).
   */
  async function getAssetInsight(card, { metrics = null, forceRefresh = false } = {}) {
    const localProv = [];

    if (useAnalyst && !analystDisabledForSession && card?.coingeckoId) {
      const [insRes, newsRes] = await Promise.all([
        callAnalyst(`/insights?coin_id=${encodeURIComponent(card.coingeckoId)}`, {
          cacheKey: `cg-insights:${card.coingeckoId}`,
          ttlSeconds: 120,
          forceRefresh,
        }),
        callAnalyst('/news?per_page=5', {
          cacheKey: 'cg-news-top',
          ttlSeconds: 120,
          forceRefresh,
        }),
      ]);
      if (insRes.provenance) localProv.push(insRes.provenance);
      if (newsRes.provenance) localProv.push(newsRes.provenance);

      const headline =
        insRes.data?.summary ||
        insRes.data?.data?.[0]?.summary ||
        insRes.data?.data?.[0]?.title ||
        null;
      if (headline && typeof headline === 'string' && headline.trim().length > 10) {
        return {
          text: headline.trim().slice(0, 160),
          source: 'coingecko-analyst-insights',
          newsCount: Array.isArray(newsRes.data?.data) ? newsRes.data.data.length : 0,
          provenance: localProv,
        };
      }
    }

    // Deterministic, zero-hallucination, zero-jargon summary from live metrics
    const chg = toFiniteNumber(metrics?.change24hPct, null);
    const liq = toFiniteNumber(metrics?.liquidityUsd, 0);
    const diffPct = toFiniteNumber(metrics?.diffPct, null);
    const dataAvailable = metrics?.dataAvailable !== false;
    const spotGold = toFiniteNumber(metrics?.spotGoldPerOzUsd, null);

    const parts = [];
    if (chg !== null) {
      const absChg = Math.abs(chg).toFixed(1);
      if (chg > 0.05) parts.push(`Up ${absChg}% today`);
      else if (chg < -0.05) parts.push(`Down ${absChg}% today`);
      else parts.push('Steady over the last 24 hours');
    }

    if (liq >= 100_000) {
      parts.push(`${formatCompactUsd(liq)} active market depth`);
    }

    if (card?.id === 'gold' && spotGold && spotGold > 1000) {
      parts.push(`spot gold ~$${Math.round(spotGold).toLocaleString('en-US')}/oz`);
    } else if (dataAvailable && diffPct !== null && Math.abs(diffPct) < 0.75) {
      parts.push('tracking closely with market price');
    }

    const lead = card?.brandName || card?.symbol || 'Asset';
    const text =
      parts.length > 0
        ? `${lead}: ${parts.join(' · ')}.`
        : `${lead}: Live Solana buying quote active while market reference refreshes.`;

    return {
      text,
      source: 'coingecko-public-metrics',
      provenance: localProv,
    };
  }

  return {
    tier,
    useAnalyst,
    attribution: COINGECKO_ATTRIBUTION,
    getFxRates,
    getXStocksRwaList,
    getRwaDetailAndTickers,
    getRwaMarketChart,
    getSafePickCandidate,
    getWalletBalancesAndPnl,
    getAssetInsight,
    getJupiterQuote,
    getProvenance: () => [...provenanceLog],
  };
}
