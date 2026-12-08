/**
 * SliceDrop — Core Gift API & Luxury Foil SVG Card Routes
 * Zero external dependencies; compatible with Node.js 20+/24 and Cloudflare Workers.
 */

import {
  SLICEDROP_VERSION,
  COINGECKO_ATTRIBUTION,
  SOLANA_CONSTANTS,
  DEFAULT_FX_RATES,
  SOLANA_ACTIONS_CORS_HEADERS,
  InputValidationError,
  isValidSolanaAddress,
  isValidSolanaSignature,
  safeDecodePathParam,
  normalizeCardId,
  getCanonicalCard,
  normalizeCurrency,
  validateAmountUsd,
  sanitizeNote,
  sanitizeShortName,
  formatCurrency,
  generateGiftId,
  sha256HexShort,
  buildMemoPayload,
} from '../contracts/gift-schema.mjs';
import { getLiveCatalog, getCardById } from '../engine/catalog.mjs';
import { evaluateFairPrice } from '../engine/fair-price.mjs';
import { analyzeSmartSpareChange } from '../engine/smart-spend.mjs';
import { createCoinGeckoClient } from '../clients/coingecko.mjs';
import { createGiftStore } from '../storage/kv-gifts.mjs';
import {
  quoteJupiterForUsd,
  buildAndSimulateJupiterSwap,
  resolvePayTokenSpec,
} from '../solana/jupiter.mjs';
import { signAndBroadcastDevnetMemo } from '../solana/ed25519-memo.mjs';

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      ...SOLANA_ACTIONS_CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

export async function readJsonBody(request) {
  let rawText = '';
  try {
    rawText = await request.text();
  } catch {
    throw new InputValidationError('Unable to read request body.');
  }
  if (!rawText.trim()) return {};
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new InputValidationError('Request body must be a JSON object.');
    }
    return parsed;
  } catch (err) {
    if (err instanceof InputValidationError) throw err;
    throw new InputValidationError('Invalid JSON request body.');
  }
}

export function resolveRequestOrigin(request, env = {}) {
  try {
    const u = new URL(request.url);
    if (u.origin && u.origin !== 'null') return u.origin;
  } catch {
    // fallback below
  }
  const fallback = String(env?.PUBLIC_BASE_URL || 'https://slicedrop.quiet-ledger-27a12e8884b5.workers.dev');
  return fallback.replace(/\/+$/, '');
}

export function buildGiftUrls(origin, giftId) {
  const cleanOrigin = String(origin || '').replace(/\/+$/, '');
  const encodedId = encodeURIComponent(String(giftId || ''));
  const shareUrl = `${cleanOrigin}/g/${encodedId}`;
  const blinkUrl = `${cleanOrigin}/api/actions/gift/${encodedId}`;
  const dialToUrl = `https://dial.to/?action=${encodeURIComponent(`solana-action:${blinkUrl}`)}`;
  return { shareUrl, blinkUrl, dialToUrl };
}

function parseBoolParam(value) {
  if (typeof value === 'boolean') return value;
  const s = String(value ?? '').trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes';
}

function round2(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

// Lightweight per-isolate rate limiter protecting Cloudflare Free Tier KV write quota
const DROP_RATE_WINDOW_MS = 10 * 60 * 1000;
const DROP_RATE_MAX_PER_IP = 25;
const DROP_RATE_BUCKETS = new Map();

function checkDropRateLimit(request, env = {}) {
  if (typeof env?.__memoryNamespace === 'string') return { allowed: true };
  const ip =
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown';
  const now = Date.now();
  const prev = (DROP_RATE_BUCKETS.get(ip) || []).filter((ts) => now - ts < DROP_RATE_WINDOW_MS);
  if (prev.length >= DROP_RATE_MAX_PER_IP) {
    const oldest = prev[0];
    const retryAfterSec = Math.max(10, Math.ceil((DROP_RATE_WINDOW_MS - (now - oldest)) / 1000));
    DROP_RATE_BUCKETS.set(ip, prev);
    return { allowed: false, retryAfterSec };
  }
  prev.push(now);
  DROP_RATE_BUCKETS.set(ip, prev);
  if (DROP_RATE_BUCKETS.size > 512) {
    const firstKey = DROP_RATE_BUCKETS.keys().next().value;
    if (firstKey !== undefined) DROP_RATE_BUCKETS.delete(firstKey);
  }
  return { allowed: true };
}

export function extractReferencePriceUsd(liveCard) {
  const candidates = [
    liveCard?.referencePriceUsd,
    liveCard?.marketPriceUsd,
    liveCard?.fairPrice?.referencePriceUsd,
    liveCard?.coingeckoPriceUsd,
  ];
  for (const c of candidates) {
    const n = Number(c);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

function extractExecutionPriceUsd(liveCard) {
  const candidates = [
    liveCard?.executionPriceUsd,
    liveCard?.fairPrice?.executionPriceUsd,
    liveCard?.dexPriceUsd,
    liveCard?.referencePriceUsd,
    liveCard?.priceUsd,
  ];
  for (const c of candidates) {
    const n = Number(c);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

export function computeGiftLiveValue(gift, liveCard) {
  const amountUsd = Number(gift?.amountUsd || 10);
  const mintMatches = Boolean(
    liveCard && (!gift?.mint || !liveCard?.mint || liveCard.mint === gift.mint)
  );
  const livePriceUsd = mintMatches
    ? extractReferencePriceUsd(liveCard) || extractExecutionPriceUsd(liveCard)
    : 0;
  const purchasePriceUsd = Number(gift?.purchasePriceUsd || gift?.referencePriceUsd || 0);
  const estimatedSlices = Number(gift?.estimatedSlices || 0);

  let currentValueUsd = amountUsd;
  if (estimatedSlices > 0 && livePriceUsd > 0) {
    currentValueUsd = round2(estimatedSlices * livePriceUsd);
  } else if (purchasePriceUsd > 0 && livePriceUsd > 0) {
    currentValueUsd = round2(amountUsd * (livePriceUsd / purchasePriceUsd));
  }

  const valueChangePct =
    amountUsd > 0 ? round2(((currentValueUsd - amountUsd) / amountUsd) * 100) : 0;

  return { currentValueUsd, valueChangePct, livePriceUsd };
}

function buildInsightLine({ gift, currentValueUsd, valueChangePct, liveCard }) {
  const brand = gift?.brandName || liveCard?.brandName || 'Asset';
  const sign = valueChangePct > 0 ? '+' : '';
  const change24h = Number(liveCard?.change24hPct ?? liveCard?.priceChange24hPct);
  if (Math.abs(valueChangePct) >= 0.05) {
    return `${brand} slice is worth $${currentValueUsd.toFixed(2)} (${sign}${valueChangePct.toFixed(2)}% vs $${Number(gift.amountUsd).toFixed(2)} wrapped) — priced via CoinGecko.`;
  }
  if (Number.isFinite(change24h)) {
    const cSign = change24h >= 0 ? '+' : '';
    return `${brand} slice tracks live at $${currentValueUsd.toFixed(2)} (${cSign}${change24h.toFixed(2)}% in 24h) — verified by Fair-Price Shield.`;
  }
  return `${brand} gift card is live at $${currentValueUsd.toFixed(2)} — backed by CoinGecko reference pricing.`;
}

function resolveRequestedCard({ cardId, outputMint }) {
  if (cardId !== undefined && cardId !== null && String(cardId).trim() !== '') {
    const normalized = normalizeCardId(cardId);
    if (normalized) return getCanonicalCard(normalized);
    const byMintOrOther = getCanonicalCard(cardId);
    if (byMintOrOther) return byMintOrOther;
    throw new InputValidationError(`Unknown gift card: ${String(cardId).slice(0, 40)}`);
  }
  if (outputMint !== undefined && outputMint !== null && String(outputMint).trim() !== '') {
    const byMint = getCanonicalCard(outputMint);
    if (byMint) return byMint;
    if (!isValidSolanaAddress(outputMint)) {
      throw new InputValidationError('Invalid outputMint Solana address.');
    }
    return {
      id: 'custom',
      brandName: 'Custom Asset',
      symbol: 'TOKEN',
      subtitle: 'Solana asset',
      mint: outputMint.trim(),
      decimals: 8,
      category: 'custom',
      assetClass: 'digital',
      foilTheme: 'titanium-silver',
      accentHex: '#64748B',
      defaultNote: 'A Solana gift slice wrapped with SliceDrop.',
    };
  }
  return getCanonicalCard('nvda');
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapNoteLines(note, maxCharsPerLine = 48) {
  const words = String(note || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return ['A real piece of the market, wrapped for you.'];
  const lines = [];
  let current = '';
  for (const w of words) {
    const next = current ? `${current} ${w}` : w;
    if (next.length <= maxCharsPerLine) {
      current = next;
    } else {
      if (current) lines.push(current);
      current = w.slice(0, maxCharsPerLine);
      if (lines.length === 1) break;
    }
  }
  if (current && lines.length < 2) lines.push(current);
  if (lines.length === 2 && words.join(' ').length > lines.join(' ').length + 2) {
    lines[1] = `${lines[1].slice(0, Math.max(1, maxCharsPerLine - 1))}…`;
  }
  return lines;
}

const FOIL_THEMES = Object.freeze({
  'emerald-silver': {
    bgStart: '#061A14',
    bgMid: '#0E3327',
    bgEnd: '#040F0C',
    foilA: '#6EE7B7',
    foilB: '#F8FAFC',
    foilC: '#10B981',
    glow: '#10B981',
    pillBg: '#064E3B',
    pillText: '#A7F3D0',
  },
  'champagne-gold': {
    bgStart: '#1C1507',
    bgMid: '#36270B',
    bgEnd: '#100C03',
    foilA: '#FEF08A',
    foilB: '#F5D06B',
    foilC: '#B4821E',
    glow: '#EAB308',
    pillBg: '#422006',
    pillText: '#FDE68A',
  },
  'crimson-slate': {
    bgStart: '#1C090D',
    bgMid: '#351119',
    bgEnd: '#0E0608',
    foilA: '#FCA5A5',
    foilB: '#F1F5F9',
    foilC: '#DC2626',
    glow: '#EF4444',
    pillBg: '#450A0A',
    pillText: '#FECACA',
  },
  'titanium-silver': {
    bgStart: '#0F172A',
    bgMid: '#1E293B',
    bgEnd: '#090E1A',
    foilA: '#F8FAFC',
    foilB: '#CBD5E1',
    foilC: '#64748B',
    glow: '#94A3B8',
    pillBg: '#1E293B',
    pillText: '#E2E8F0',
  },
  'prism-iridescent': {
    bgStart: '#100D26',
    bgMid: '#241E5A',
    bgEnd: '#090717',
    foilA: '#A5B4FC',
    foilB: '#38BDF8',
    foilC: '#C084FC',
    glow: '#818CF8',
    pillBg: '#1E1B4B',
    pillText: '#C7D2FE',
  },
});

export function renderGiftCardSvg({ gift, card }) {
  const baseCard = card || getCanonicalCard(gift?.cardId || 'nvda') || getCanonicalCard('nvda');
  const theme = FOIL_THEMES[gift?.foilTheme || baseCard?.foilTheme] || FOIL_THEMES['emerald-silver'];

  const brandName = gift?.brandName || baseCard.brandName;
  const symbol = gift?.symbol || baseCard.symbol;
  const subtitle = gift?.subtitle || baseCard.subtitle;
  const amountUsd = Number(gift?.amountUsd || 10);
  const displayAmount =
    gift?.displayAmount ||
    formatCurrency(amountUsd, gift?.currency || 'USD', DEFAULT_FX_RATES);
  const senderName = gift?.senderName || 'SliceDrop';
  const recipientName = gift?.recipientName || 'You';
  const note = gift?.note || baseCard.defaultNote;
  const isUnwrapped = String(gift?.status || '').toUpperCase() === 'UNWRAPPED';
  const statusLabel = isUnwrapped ? 'UNWRAPPED ✓' : 'WRAPPED GIFT';
  const shieldLabel =
    gift?.fairPrice?.shortLabel ||
    (baseCard.weekendSafeAlternative ? '24/7 Fair Price' : 'Fair-Price Shield');
  const shieldColor =
    gift?.fairPrice?.status === 'MARKUP_WARNING'
      ? '#FB923C'
      : gift?.fairPrice?.status === 'ELEVATED'
        ? '#FBBF24'
        : '#34D399';
  const giftIdLabel = gift?.id ? `#${gift.id}` : `#preview-${baseCard.id}`;
  const noteLines = wrapNoteLines(note, 52);

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="${escapeXml(brandName)} ${escapeXml(displayAmount)} SliceDrop Gift Card">
  <defs>
    <linearGradient id="cardBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${theme.bgStart}"/>
      <stop offset="52%" stop-color="${theme.bgMid}"/>
      <stop offset="100%" stop-color="${theme.bgEnd}"/>
    </linearGradient>
    <linearGradient id="foilGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${theme.foilA}"/>
      <stop offset="50%" stop-color="${theme.foilB}"/>
      <stop offset="100%" stop-color="${theme.foilC}"/>
    </linearGradient>
    <linearGradient id="sheenGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.16"/>
      <stop offset="35%" stop-color="#FFFFFF" stop-opacity="0.02"/>
      <stop offset="65%" stop-color="${theme.foilA}" stop-opacity="0.10"/>
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>
    </linearGradient>
    <radialGradient id="orbGlow" cx="78%" cy="24%" r="48%">
      <stop offset="0%" stop-color="${theme.glow}" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="${theme.glow}" stop-opacity="0"/>
    </radialGradient>
    <clipPath id="cardClip">
      <rect x="36" y="32" width="1128" height="566" rx="34"/>
    </clipPath>
  </defs>

  <rect width="1200" height="630" fill="#05070B"/>

  <g clip-path="url(#cardClip)">
    <rect x="36" y="32" width="1128" height="566" rx="34" fill="url(#cardBg)"/>
    <rect x="36" y="32" width="1128" height="566" rx="34" fill="url(#orbGlow)"/>
    <polygon points="36,32 540,32 220,598 36,598" fill="url(#sheenGrad)"/>
    <polygon points="780,32 1040,32 700,598 520,598" fill="url(#sheenGrad)" opacity="0.65"/>

    <!-- Subtle luxury metallic rings -->
    <circle cx="965" cy="175" r="215" fill="none" stroke="url(#foilGrad)" stroke-opacity="0.14" stroke-width="1.5"/>
    <circle cx="965" cy="175" r="155" fill="none" stroke="url(#foilGrad)" stroke-opacity="0.18" stroke-width="1"/>
    <circle cx="965" cy="175" r="95" fill="none" stroke="url(#foilGrad)" stroke-opacity="0.10" stroke-width="1"/>
  </g>

  <!-- Metallic foil card border -->
  <rect x="36" y="32" width="1128" height="566" rx="34" fill="none" stroke="url(#foilGrad)" stroke-width="2.5" stroke-opacity="0.72"/>
  <rect x="46" y="42" width="1108" height="546" rx="26" fill="none" stroke="#FFFFFF" stroke-width="1" stroke-opacity="0.12"/>

  <!-- Top Brand Header -->
  <g transform="translate(88, 86)">
    <polygon points="16,0 32,16 16,32 0,16" fill="url(#foilGrad)"/>
    <polygon points="16,6 26,16 16,26 6,16" fill="${theme.bgStart}"/>
    <text x="46" y="23" fill="#F8FAFC" font-family="Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="22" font-weight="800" letter-spacing="3">SLICEDROP</text>
    <text x="202" y="22" fill="#94A3B8" font-family="Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="14" font-weight="600" letter-spacing="1.5">SOLANA GIFT CARD</text>
  </g>

  <!-- Top-Right Status & Fair-Price Shield Badges -->
  <g transform="translate(728, 74)">
    <rect x="0" y="0" width="206" height="38" rx="19" fill="#0B1220" fill-opacity="0.78" stroke="${shieldColor}" stroke-opacity="0.65" stroke-width="1.2"/>
    <circle cx="22" cy="19" r="5.5" fill="${shieldColor}"/>
    <text x="36" y="24" fill="#F8FAFC" font-family="Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="14" font-weight="700">${escapeXml(shieldLabel)}</text>

    <rect x="220" y="0" width="166" height="38" rx="19" fill="${theme.pillBg}" stroke="url(#foilGrad)" stroke-opacity="0.55" stroke-width="1.2"/>
    <text x="303" y="24" text-anchor="middle" fill="${theme.pillText}" font-family="Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="13" font-weight="800" letter-spacing="1">${escapeXml(statusLabel)}</text>
  </g>

  <!-- Center-Left Brand Identity -->
  <g transform="translate(88, 224)">
    <rect x="0" y="-44" width="112" height="30" rx="15" fill="#FFFFFF" fill-opacity="0.10" stroke="url(#foilGrad)" stroke-opacity="0.45"/>
    <text x="56" y="-24" text-anchor="middle" fill="${theme.foilA}" font-family="'JetBrains Mono', ui-monospace, SFMono-Regular, monospace" font-size="14" font-weight="700">${escapeXml(symbol)}</text>

    <text x="0" y="54" fill="url(#foilGrad)" font-family="Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="82" font-weight="900" letter-spacing="-2">${escapeXml(brandName)}</text>
    <text x="2" y="96" fill="#CBD5E1" font-family="Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="24" font-weight="500">${escapeXml(subtitle)}</text>
  </g>

  <!-- Center-Right Gift Value Foil Display -->
  <g transform="translate(1112, 230)" text-anchor="end">
    <text x="0" y="-12" fill="#94A3B8" font-family="Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="15" font-weight="700" letter-spacing="2.2">GIFT VALUE</text>
    <text x="0" y="70" fill="url(#foilGrad)" font-family="Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="86" font-weight="900" letter-spacing="-2">${escapeXml(displayAmount)}</text>
    <text x="0" y="106" fill="#94A3B8" font-family="'JetBrains Mono', ui-monospace, SFMono-Regular, monospace" font-size="15" font-weight="600">${escapeXml(giftIdLabel)} · $${amountUsd.toFixed(2)} USD</text>
  </g>

  <!-- Personal Note Glass Panel -->
  <g transform="translate(88, 376)">
    <rect x="0" y="0" width="1024" height="122" rx="20" fill="#050A14" fill-opacity="0.56" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="1.2"/>
    <text x="28" y="34" fill="#94A3B8" font-family="Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="14" font-weight="700" letter-spacing="1.2">FROM ${escapeXml(senderName.toUpperCase())}  →  TO ${escapeXml(recipientName.toUpperCase())}</text>
    <text x="28" y="72" fill="#F8FAFC" font-family="Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="23" font-weight="600">“${escapeXml(noteLines[0])}${noteLines.length === 1 ? '”' : ''}</text>
    ${noteLines[1] ? `<text x="28" y="102" fill="#E2E8F0" font-family="Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="23" font-weight="600">${escapeXml(noteLines[1])}”</text>` : ''}
  </g>

  <!-- Footer -->
  <g transform="translate(88, 550)">
    <text x="0" y="0" fill="#94A3B8" font-family="Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="15" font-weight="600">1-Tap Solana Blink Unwrap · Zero-Jargon RWA Gift Card</text>
    <text x="1024" y="0" text-anchor="end" fill="#94A3B8" font-family="Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="15" font-weight="600">${escapeXml(COINGECKO_ATTRIBUTION.text)}</text>
  </g>
</svg>`;
}

export async function handleGiftApiRequest(request, env = {}, ctx = {}) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();
  const origin = resolveRequestOrigin(request, env);
  const store = createGiftStore(env);

  // 1. GET /api/health
  if (method === 'GET' && path === '/api/health') {
    return jsonResponse({
      ok: true,
      service: 'slicedrop',
      version: SLICEDROP_VERSION,
      timestamp: new Date().toISOString(),
      kvBacked: store.isKvBacked,
      devnetSignerConfigured: Boolean(env?.DEVNET_SIGNER_SEED_HEX),
      devnetSignerPublicKey: SOLANA_CONSTANTS.DEVNET_SIGNER_PUBKEY,
      attribution: COINGECKO_ATTRIBUTION,
    });
  }

  // 2. GET /api/catalog
  if (method === 'GET' && path === '/api/catalog') {
    const currency = normalizeCurrency(url.searchParams.get('currency'));
    const amountUsd = validateAmountUsd(url.searchParams.get('amountUsd'), 10);
    const simulateWeekend = parseBoolParam(url.searchParams.get('simulateWeekend'));
    const forceRefresh = parseBoolParam(url.searchParams.get('forceRefresh'));

    const catalog = await getLiveCatalog({
      env,
      currency,
      amountUsd,
      simulateWeekend,
      forceRefresh,
    });

    return jsonResponse({
      ...catalog,
      attribution: catalog?.attribution || COINGECKO_ATTRIBUTION,
    });
  }

  // 3. GET /api/wallet/smart-spend
  if (method === 'GET' && path === '/api/wallet/smart-spend') {
    const rawAddress = (url.searchParams.get('address') || 'demo').trim();
    const amountUsd = validateAmountUsd(url.searchParams.get('amountUsd'), 10);
    const isDemo = rawAddress.toLowerCase() === 'demo';
    if (!isDemo && !isValidSolanaAddress(rawAddress)) {
      throw new InputValidationError(
        'Invalid Solana wallet address. Provide a valid Base58 address or "demo".'
      );
    }

    const cgClient = createCoinGeckoClient(env);
    const result = await analyzeSmartSpareChange({
      walletAddress: isDemo ? 'demo' : rawAddress,
      amountUsd,
      env,
      cgClient,
    });

    return jsonResponse({
      ...result,
      attribution: result?.attribution || COINGECKO_ATTRIBUTION,
    });
  }

  // 4. POST /api/gift/quote
  if (method === 'POST' && path === '/api/gift/quote') {
    const body = await readJsonBody(request);
    const card = resolveRequestedCard({ cardId: body.cardId, outputMint: body.outputMint });
    const amountUsd = validateAmountUsd(body.amountUsd, 10);
    const simulateWeekend = Boolean(body.simulateWeekend);
    const payToken = resolvePayTokenSpec({
      inputMint: body.inputMint,
      payTokenSymbol: body.payTokenSymbol,
    });

    const liveCard =
      card.id !== 'custom'
        ? await getCardById({ cardId: card.id, env, amountUsd, simulateWeekend }).catch(() => null)
        : null;
    const effectiveCard = liveCard || card;
    const targetMint =
      body.outputMint && isValidSolanaAddress(body.outputMint)
        ? body.outputMint.trim()
        : effectiveCard.mint;
    const targetDecimals =
      body.outputMint && isValidSolanaAddress(body.outputMint)
        ? card.decimals
        : effectiveCard.decimals ?? card.decimals;

    const quote = await quoteJupiterForUsd({
      inputMint: payToken.mint,
      inputDecimals: payToken.decimals,
      outputMint: targetMint,
      outputDecimals: targetDecimals,
      amountUsd,
      payTokenPriceUsd: body.payTokenPriceUsd,
      slippageBps: body.slippageBps || 100,
      env,
    });

    const referencePriceUsd = extractReferencePriceUsd(liveCard);
    const fairPrice = evaluateFairPrice({
      card: effectiveCard,
      referencePriceUsd,
      executionPriceUsd: quote.executionPriceUsd,
      priceImpactPct: quote.priceImpactPct,
      simulateWeekend,
    });

    return jsonResponse({
      card: effectiveCard,
      amountUsd,
      payToken,
      quote: {
        inputMint: quote.inputMint,
        outputMint: quote.outputMint,
        inAmount: quote.inAmount,
        outAmount: quote.outAmount,
        inUi: quote.inUi,
        outUi: quote.outUi,
        swapUsdValue: quote.swapUsdValue,
        priceImpactPct: quote.priceImpactPct,
        executionPriceUsd: quote.executionPriceUsd,
        routeLabels: quote.routeLabels,
        source: quote.source,
      },
      fairPrice,
      attribution: COINGECKO_ATTRIBUTION,
    });
  }

  // 5. POST /api/gift/build-swap
  if (method === 'POST' && path === '/api/gift/build-swap') {
    const body = await readJsonBody(request);
    const card = resolveRequestedCard({ cardId: body.cardId, outputMint: body.outputMint });
    const amountUsd = validateAmountUsd(body.amountUsd, 10);
    const simulateWeekend = Boolean(body.simulateWeekend);
    const simulateOnly = body.simulateOnly !== false;
    const payToken = resolvePayTokenSpec({
      inputMint: body.inputMint,
      payTokenSymbol: body.payTokenSymbol,
    });

    const liveCard =
      card.id !== 'custom'
        ? await getCardById({ cardId: card.id, env, amountUsd, simulateWeekend }).catch(() => null)
        : null;
    const effectiveCard = liveCard || card;
    const targetMint =
      body.outputMint && isValidSolanaAddress(body.outputMint)
        ? body.outputMint.trim()
        : effectiveCard.mint;
    const targetDecimals =
      body.outputMint && isValidSolanaAddress(body.outputMint)
        ? card.decimals
        : effectiveCard.decimals ?? card.decimals;

    const swapResult = await buildAndSimulateJupiterSwap({
      inputMint: payToken.mint,
      inputDecimals: payToken.decimals,
      outputMint: targetMint,
      outputDecimals: targetDecimals,
      amountUsd,
      payTokenPriceUsd: body.payTokenPriceUsd,
      userPublicKey: body.userPublicKey,
      simulateOnly,
      slippageBps: body.slippageBps || 100,
      env,
    });

    const referencePriceUsd = extractReferencePriceUsd(liveCard);
    const fairPrice = evaluateFairPrice({
      card: effectiveCard,
      referencePriceUsd,
      executionPriceUsd: swapResult.quote.executionPriceUsd,
      priceImpactPct: swapResult.quote.priceImpactPct,
      simulateWeekend,
    });

    return jsonResponse({
      card: effectiveCard,
      amountUsd,
      payToken,
      ...swapResult,
      fairPrice,
      attribution: COINGECKO_ATTRIBUTION,
    });
  }

  // 6. POST /api/gift/drop
  if (method === 'POST' && path === '/api/gift/drop') {
    const rateCheck = checkDropRateLimit(request, env);
    if (!rateCheck.allowed) {
      return jsonResponse(
        {
          error: 'Too many gift cards created recently. Please wait a moment and try again.',
          retryAfterSeconds: rateCheck.retryAfterSec,
        },
        429,
        { 'Retry-After': String(rateCheck.retryAfterSec) }
      );
    }

    const body = await readJsonBody(request);
    const normalizedCardId =
      body.cardId !== undefined && body.cardId !== null && String(body.cardId).trim() !== ''
        ? normalizeCardId(body.cardId)
        : 'nvda';
    if (!normalizedCardId) {
      throw new InputValidationError(`Unsupported gift cardId: ${String(body.cardId).slice(0, 40)}`);
    }

    const canonicalCard = getCanonicalCard(normalizedCardId);
    const amountUsd = validateAmountUsd(body.amountUsd, 10);
    const currency = normalizeCurrency(body.currency || 'USD');
    const note = sanitizeNote(body.note, 120) || canonicalCard.defaultNote;
    const senderName = sanitizeShortName(body.senderName, 'A friend', 28);
    const recipientName = sanitizeShortName(body.recipientName, 'You', 28);
    const simulateWeekend = Boolean(body.simulateWeekend);
    const payToken = resolvePayTokenSpec({
      inputMint: body.inputMint,
      payTokenSymbol: body.payTokenSymbol,
    });
    const validUserPubkey =
      typeof body.userPublicKey === 'string' && isValidSolanaAddress(body.userPublicKey)
        ? body.userPublicKey.trim()
        : undefined;

    const liveCard = await getCardById({
      cardId: canonicalCard.id,
      env,
      amountUsd,
      simulateWeekend,
    }).catch(() => null);
    const card = liveCard
      ? {
          ...canonicalCard,
          brandName: liveCard.brandName || canonicalCard.brandName,
          symbol: liveCard.symbol || canonicalCard.symbol,
          subtitle: liveCard.subtitle || canonicalCard.subtitle,
          mint: liveCard.mint || canonicalCard.mint,
          decimals: liveCard.decimals ?? canonicalCard.decimals,
        }
      : canonicalCard;

    // Run server-verified Mainnet Jupiter Swap v1 simulation directly (never trust client-supplied proof)
    let liveQuote = null;
    let verifiedMainnetSim = null;
    const simInput =
      validUserPubkey && payToken.mint !== card.mint
        ? { mint: payToken.mint, decimals: payToken.decimals, priceUsd: body.payTokenPriceUsd }
        : { mint: SOLANA_CONSTANTS.USDC_MINT, decimals: SOLANA_CONSTANTS.USDC_DECIMALS, priceUsd: 1 };

    try {
      const swapRes = await buildAndSimulateJupiterSwap({
        inputMint: simInput.mint,
        inputDecimals: simInput.decimals,
        outputMint: card.mint,
        outputDecimals: card.decimals,
        amountUsd,
        payTokenPriceUsd: simInput.priceUsd,
        userPublicKey: validUserPubkey,
        simulateOnly: true,
        slippageBps: 100,
        env,
      });
      if (swapRes?.quote) {
        const q = swapRes.quote;
        liveQuote = {
          inputMint: q.inputMint,
          outputMint: q.outputMint,
          inAmount: q.inAmount,
          outAmount: q.outAmount,
          inUi: q.inUi,
          outUi: q.outUi,
          swapUsdValue: q.swapUsdValue,
          priceImpactPct: q.priceImpactPct,
          executionPriceUsd: q.executionPriceUsd,
          routeLabels: q.routeLabels,
          source: q.source,
        };
      }
      if (swapRes?.simulation) {
        verifiedMainnetSim = {
          passed: Boolean(swapRes.simulation.passed),
          unitsConsumed: Number(swapRes.simulation.unitsConsumed) || null,
          logsCount: Number(swapRes.simulation.logsCount) || null,
          usedDemoSimulationWallet: Boolean(swapRes.usedDemoSimulationWallet),
          routeLabels: Array.isArray(swapRes.quote?.routeLabels)
            ? swapRes.quote.routeLabels.slice(0, 6)
            : [],
          verifiedServerSide: true,
        };
      }
    } catch {
      // Fall back to direct Jupiter quote if Mainnet RPC simulation is momentarily unavailable
      try {
        const q = await quoteJupiterForUsd({
          inputMint: simInput.mint,
          inputDecimals: simInput.decimals,
          outputMint: card.mint,
          outputDecimals: card.decimals,
          amountUsd,
          payTokenPriceUsd: simInput.priceUsd,
          slippageBps: 100,
          env,
        });
        liveQuote = {
          inputMint: q.inputMint,
          outputMint: q.outputMint,
          inAmount: q.inAmount,
          outAmount: q.outAmount,
          inUi: q.inUi,
          outUi: q.outUi,
          swapUsdValue: q.swapUsdValue,
          priceImpactPct: q.priceImpactPct,
          executionPriceUsd: q.executionPriceUsd,
          routeLabels: q.routeLabels,
          source: q.source,
        };
      } catch {
        liveQuote = null;
      }
    }

    const referencePriceUsd = extractReferencePriceUsd(liveCard);
    const executionPriceUsd =
      liveQuote?.executionPriceUsd || extractExecutionPriceUsd(liveCard) || referencePriceUsd;
    const priceImpactPct = liveQuote?.priceImpactPct ?? 0;

    const fairPrice = evaluateFairPrice({
      card: liveCard || card,
      referencePriceUsd,
      executionPriceUsd,
      priceImpactPct,
      simulateWeekend,
    });

    const giftId = generateGiftId();
    const msgHash = await sha256HexShort(`${note}${senderName}${giftId}`, 12);
    const memoText = buildMemoPayload({
      giftId,
      symbol: card.symbol,
      amountUsd,
      fairDiffBps: fairPrice.diffBps,
      msgHash,
    });

    const devnetReceipt = await signAndBroadcastDevnetMemo({
      memoText,
      seedHex: env?.DEVNET_SIGNER_SEED_HEX,
      rpcUrl: env?.SOLANA_DEVNET_RPC,
    });

    const fxRates = liveCard?.fxRates || DEFAULT_FX_RATES;
    const estimatedSlices =
      liveQuote?.outUi > 0
        ? liveQuote.outUi
        : executionPriceUsd > 0
          ? amountUsd / executionPriceUsd
          : 0;

    const { shareUrl, blinkUrl, dialToUrl } = buildGiftUrls(origin, giftId);

    const validatedSwapSig =
      typeof body.swapTxSignature === 'string' && isValidSolanaSignature(body.swapTxSignature)
        ? body.swapTxSignature.trim()
        : null;

    const giftRecord = {
      id: giftId,
      status: 'WRAPPED',
      createdAt: new Date().toISOString(),
      unwrappedAt: null,
      unwrappedBy: null,
      claimTxSignature: null,
      cardId: card.id,
      brandName: card.brandName,
      symbol: card.symbol,
      subtitle: card.subtitle,
      mint: card.mint,
      decimals: card.decimals,
      category: card.category,
      assetClass: card.assetClass,
      foilTheme: card.foilTheme,
      accentHex: card.accentHex,
      amountUsd,
      currency,
      displayAmount: formatCurrency(amountUsd, currency, fxRates),
      payTokenSymbol: payToken.symbol,
      payTokenMint: payToken.mint,
      note,
      senderName,
      recipientName,
      msgHash,
      referencePriceUsd,
      purchasePriceUsd: executionPriceUsd,
      estimatedSlices,
      fairPrice,
      quote: liveQuote,
      memoText,
      devnetReceipt,
      mainnetSimulation: verifiedMainnetSim,
      swapTxSignature: validatedSwapSig,
      shareUrl,
      blinkUrl,
      dialToUrl,
    };

    const savedGift = await store.saveGift(giftRecord);

    return jsonResponse({
      gift: savedGift,
      shareUrl,
      blinkUrl,
      dialToUrl,
      devnetReceipt,
      mainnetSimulation: verifiedMainnetSim,
      attribution: COINGECKO_ATTRIBUTION,
    });
  }

  // 7. GET /api/gift/:id
  const giftMatch = method === 'GET' ? path.match(/^\/api\/gift\/([^/]+)$/) : null;
  if (giftMatch) {
    const giftId = safeDecodePathParam(giftMatch[1]);
    const gift = await store.getGift(giftId);
    if (!gift) {
      return jsonResponse({ error: 'Gift card not found.', id: giftId }, 404);
    }

    const liveCard = await getCardById({
      cardId: gift.cardId,
      env,
      amountUsd: gift.amountUsd,
    }).catch(() => null);

    const { currentValueUsd, valueChangePct } = computeGiftLiveValue(gift, liveCard);
    const insightLine = buildInsightLine({ gift, currentValueUsd, valueChangePct, liveCard });
    const { shareUrl, blinkUrl, dialToUrl } = buildGiftUrls(origin, gift.id);

    // Keep status consistently uppercase ('WRAPPED' | 'UNWRAPPED')
    const normalizedGift = {
      ...gift,
      status: String(gift.status || 'WRAPPED').toUpperCase(),
    };

    const realProvenance = Array.isArray(liveCard?.provenance)
      ? liveCard.provenance.filter((p) => p && p.status === 200)
      : [];

    return jsonResponse({
      gift: normalizedGift,
      liveCard,
      currentValueUsd,
      valueChangePct,
      insightLine,
      shareUrl,
      blinkUrl,
      dialToUrl,
      provenance: realProvenance,
      attribution: COINGECKO_ATTRIBUTION,
    });
  }

  // 8. GET /api/card-svg/:id
  const svgMatch = method === 'GET' ? path.match(/^\/api\/card-svg\/([^/]+)$/) : null;
  if (svgMatch) {
    const id = safeDecodePathParam(svgMatch[1]);
    const gift = await store.getGift(id);
    const card = gift
      ? getCanonicalCard(gift.cardId)
      : getCanonicalCard(id) || getCanonicalCard('nvda');

    const svg = renderGiftCardSvg({ gift, card });
    return new Response(svg, {
      status: 200,
      headers: {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=60',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        ...SOLANA_ACTIONS_CORS_HEADERS,
      },
    });
  }

  return jsonResponse({ error: 'API endpoint not found.', path }, 404);
}
