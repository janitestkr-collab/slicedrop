/**
 * SliceDrop — Phase 0 Shared Contract & Schema (SSOT across W1, W2, W3, W4)
 * Zero external dependencies; works identically in Node.js 20+/24 and Cloudflare Workers.
 */

export const SLICEDROP_VERSION = '1.0.0';

export const COINGECKO_ATTRIBUTION = Object.freeze({
  text: 'Data powered by CoinGecko',
  url: 'https://www.coingecko.com/en/api',
});

export const SOLANA_CONSTANTS = Object.freeze({
  USDC_MINT: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  USDC_DECIMALS: 6,
  WSOL_MINT: 'So11111111111111111111111111111111111111112',
  WSOL_DECIMALS: 9,
  JUP_MINT: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  JUP_DECIMALS: 6,
  BONK_MINT: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
  BONK_DECIMALS: 5,
  MEMO_PROGRAM_ID: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
  TOKEN_PROGRAM_ID: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  TOKEN_2022_PROGRAM_ID: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  MAINNET_CAIP2: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
  DEVNET_CAIP2: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
  ACTION_VERSION: '2.1.3',
  // Verified live active Mainnet public wallet holding SOL + USDC for free 0-cost simulateTransaction dry-runs
  DEMO_SIM_WALLET: 'MfDuWeqSHEqTFVYZ7LoexgAK9dxk7cy4DFJWjWMGVWa',
  DEMO_SIM_SOL_WALLET: 'HYe4vSaEGqQKnDrxWDrk3o5H2gznv7qtij5G6NNG8WHd',
  // Public key of SliceDrop Devnet Memo receipt signer (private seed stored strictly in Wrangler Secret)
  DEVNET_SIGNER_PUBKEY: 'HNGrSMLx4ZD5SJa4xcaCebmMXXm6iwUMeMF5kZ5NdBQB',
  MAINNET_SIM_RPCS: [
    'https://solana-rpc.publicnode.com',
    'https://api.mainnet-beta.solana.com',
  ],
  MAINNET_TOKEN_RPCS: [
    'https://api.mainnet-beta.solana.com',
    'https://solana-rpc.publicnode.com',
  ],
  DEVNET_RPCS: [
    'https://api.devnet.solana.com',
    'https://solana-devnet.gateway.tatum.io',
    'https://api.zan.top/solana-devnet',
    'https://solana-devnet.api.onfinality.io/public',
    'https://devnet.rpcpool.com',
  ],
});

/**
 * Canonical 5 Gift Cards (verified live on Jupiter Swap v1 + Solana xStocks ecosystem)
 * Note: Backed xStocks (NVDAx/GLDx/TSLAx/AAPLx) use SPL Token-2022 with 8 decimals.
 */
export const CANONICAL_GIFT_CARDS = Object.freeze([
  Object.freeze({
    id: 'nvda',
    brandName: 'Nvidia',
    symbol: 'NVDAx',
    subtitle: 'AI chip leader',
    mint: 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh',
    decimals: 8,
    tokenProgram: SOLANA_CONSTANTS.TOKEN_2022_PROGRAM_ID,
    coingeckoId: 'nvidia-xstock',
    referenceCoinId: 'nvidia-xstock',
    topPoolAddress: '49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6',
    category: 'rwa',
    assetClass: 'stock',
    foilTheme: 'emerald-silver',
    accentHex: '#10B981',
    isProtectedInvestment: true,
    weekendSafeAlternative: false,
    defaultNote: 'Happy birthday! A real slice of Nvidia.',
  }),
  Object.freeze({
    id: 'gold',
    brandName: 'Gold',
    symbol: 'GLDx',
    subtitle: '24/7 digital gold',
    mint: 'Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re',
    decimals: 8,
    tokenProgram: SOLANA_CONSTANTS.TOKEN_2022_PROGRAM_ID,
    coingeckoId: 'gold-xstock',
    referenceCoinId: 'pax-gold',
    topPoolAddress: '78ReVNMLGRWmjtf2HmBoHUe2pRcsctXTTbxJnbhchyze',
    category: 'rwa',
    assetClass: 'commodity',
    foilTheme: 'champagne-gold',
    accentHex: '#C99B3B',
    isProtectedInvestment: true,
    weekendSafeAlternative: true,
    defaultNote: 'Wishing you golden moments — real gold.',
  }),
  Object.freeze({
    id: 'tsla',
    brandName: 'Tesla',
    symbol: 'TSLAx',
    subtitle: 'Electric & robotics',
    mint: 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB',
    decimals: 8,
    tokenProgram: SOLANA_CONSTANTS.TOKEN_2022_PROGRAM_ID,
    coingeckoId: 'tesla-xstock',
    referenceCoinId: 'tesla-xstock',
    topPoolAddress: '8aDaBQkTrS6HVMjyc6EZebgdiaXhLYGriDWKWWp1NpFF',
    category: 'rwa',
    assetClass: 'stock',
    foilTheme: 'crimson-slate',
    accentHex: '#DC2626',
    isProtectedInvestment: true,
    weekendSafeAlternative: false,
    defaultNote: 'Fuel for your next big ride — a slice of Tesla.',
  }),
  Object.freeze({
    id: 'aapl',
    brandName: 'Apple',
    symbol: 'AAPLx',
    subtitle: 'Everyday tech icon',
    mint: 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp',
    decimals: 8,
    tokenProgram: SOLANA_CONSTANTS.TOKEN_2022_PROGRAM_ID,
    coingeckoId: 'apple-xstock',
    referenceCoinId: 'apple-xstock',
    topPoolAddress: 'CKwJZwm7oj3nu4653N1EpDrqXbXAYXoPFiPeEnLouF8y',
    category: 'rwa',
    assetClass: 'stock',
    foilTheme: 'titanium-silver',
    accentHex: '#475569',
    isProtectedInvestment: true,
    weekendSafeAlternative: false,
    defaultNote: 'A timeless piece of Apple, wrapped just for you.',
  }),
  Object.freeze({
    id: 'safe-pick',
    brandName: 'Safe Pick',
    symbol: 'JUP',
    subtitle: 'Vetted high-liquidity pick',
    mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    decimals: 6,
    tokenProgram: SOLANA_CONSTANTS.TOKEN_PROGRAM_ID,
    coingeckoId: 'jupiter-exchange-solana',
    referenceCoinId: 'jupiter-exchange-solana',
    topPoolAddress: 'C1MgLjobfoNkKzaSAFgGCR3r41428a363c3a82671153',
    category: 'safe-pick',
    assetClass: 'vetted-digital',
    foilTheme: 'prism-iridescent',
    accentHex: '#6366F1',
    isProtectedInvestment: false,
    weekendSafeAlternative: false,
    defaultNote: 'A vetted Safe Pick screened for deep liquidity.',
  }),
]);

export const PROTECTED_RWA_MINTS = new Set(
  CANONICAL_GIFT_CARDS.filter((c) => c.isProtectedInvestment).map((c) => c.mint)
);

export const PRESET_AMOUNTS_USD = Object.freeze([5, 10, 25]);

export const SUPPORTED_CURRENCIES = Object.freeze({
  USD: Object.freeze({ code: 'USD', symbol: '$', decimals: 2, label: 'USD' }),
  KRW: Object.freeze({ code: 'KRW', symbol: '₩', decimals: 0, label: 'KRW' }),
  EUR: Object.freeze({ code: 'EUR', symbol: '€', decimals: 2, label: 'EUR' }),
  JPY: Object.freeze({ code: 'JPY', symbol: '¥', decimals: 0, label: 'JPY' }),
});

export const DEFAULT_FX_RATES = Object.freeze({
  USD: 1,
  KRW: 1380,
  EUR: 0.92,
  JPY: 156,
});

export const FAIR_PRICE_THRESHOLDS = Object.freeze({
  DISCOUNT_PCT: -0.5,
  FAIR_MAX_PCT: 0.75,
  ELEVATED_MAX_PCT: 1.5,
  MARKUP_WARN_PCT: 1.5,
});

export const GIFT_KV_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

export const SOLANA_ACTIONS_CORS_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Accept-Action-Version, X-Accept-Blockchain-Ids',
  'Access-Control-Expose-Headers': 'X-Action-Version, X-Blockchain-Ids',
  'X-Action-Version': SOLANA_CONSTANTS.ACTION_VERSION,
  'X-Blockchain-Ids': `${SOLANA_CONSTANTS.DEVNET_CAIP2}, ${SOLANA_CONSTANTS.MAINNET_CAIP2}`,
  'X-Content-Type-Options': 'nosniff',
});

export class InputValidationError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'InputValidationError';
    this.statusCode = statusCode;
  }
}

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BASE58_SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,96}$/;

export function isValidSolanaAddress(value) {
  return typeof value === 'string' && BASE58_RE.test(value.trim());
}

export function isValidSolanaSignature(value) {
  return typeof value === 'string' && BASE58_SIG_RE.test(value.trim());
}

export function safeDecodePathParam(raw) {
  try {
    return decodeURIComponent(String(raw ?? ''));
  } catch {
    throw new InputValidationError('Malformed URL path parameter.', 400);
  }
}

export function normalizeCardId(raw) {
  const s = String(raw || 'nvda').trim().toLowerCase();
  const byId = CANONICAL_GIFT_CARDS.find((c) => c.id === s);
  if (byId) return byId.id;
  const bySym = CANONICAL_GIFT_CARDS.find(
    (c) => c.symbol.toLowerCase() === s || c.brandName.toLowerCase() === s
  );
  if (bySym) return bySym.id;
  return null;
}

export function getCanonicalCard(idOrMintOrSymbol) {
  const s = String(idOrMintOrSymbol || '').trim();
  if (!s) return CANONICAL_GIFT_CARDS[0];
  return (
    CANONICAL_GIFT_CARDS.find(
      (c) =>
        c.id === s.toLowerCase() ||
        c.mint === s ||
        c.symbol.toLowerCase() === s.toLowerCase() ||
        c.brandName.toLowerCase() === s.toLowerCase()
    ) || null
  );
}

export function normalizeCurrency(raw) {
  const code = String(raw || 'USD').trim().toUpperCase();
  return Object.prototype.hasOwnProperty.call(SUPPORTED_CURRENCIES, code) ? code : 'USD';
}

export function validateAmountUsd(raw, fallback = 10) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1 || n > 500) {
    throw new InputValidationError('Gift amount must be between $1 and $500 USD.');
  }
  return Math.round(n * 100) / 100;
}

export function sanitizeNote(raw, maxLen = 120) {
  const cleaned = String(raw ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, maxLen);
}

export function sanitizeShortName(raw, fallback = 'A friend', maxLen = 28) {
  const cleaned = sanitizeNote(raw, maxLen);
  return cleaned || fallback;
}

export function formatCurrency(usdAmount, currencyCode = 'USD', fxRates = DEFAULT_FX_RATES) {
  const code = normalizeCurrency(currencyCode);
  const spec = SUPPORTED_CURRENCIES[code];
  const rate = Number(fxRates?.[code]) || DEFAULT_FX_RATES[code] || 1;
  const converted = Number(usdAmount || 0) * rate;
  const rounded =
    spec.decimals === 0 ? Math.round(converted) : Math.round(converted * 100) / 100;
  const formattedNum = rounded.toLocaleString('en-US', {
    minimumFractionDigits: spec.decimals,
    maximumFractionDigits: spec.decimals,
  });
  return `${spec.symbol}${formattedNum}`;
}

export function generateGiftId() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let suffix = '';
  for (let i = 0; i < bytes.length; i++) {
    suffix += alphabet[bytes[i] % alphabet.length];
  }
  return `sd_${suffix}`;
}

export async function sha256HexShort(text, length = 12) {
  const data = new TextEncoder().encode(String(text || ''));
  const digest = await crypto.subtle.digest('SHA-256', data);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return hex.slice(0, length);
}

/**
 * Exact canonical Devnet Memo receipt payload:
 * SLICEDROP|v1|<giftId>|<sym>|<usd>|<fairDiffBps>|<msgHash>
 */
export function buildMemoPayload({ giftId, symbol, amountUsd, fairDiffBps, msgHash }) {
  const cleanId = String(giftId || 'sd_unknown').replace(/[^a-zA-Z0-9_-]/g, '');
  const cleanSym = String(symbol || 'NVDAx').replace(/[^a-zA-Z0-9]/g, '');
  const usdStr = Number(amountUsd || 10).toFixed(2);
  const bpsNum = Number.isFinite(Number(fairDiffBps)) ? Math.round(Number(fairDiffBps)) : 0;
  const bpsStr = bpsNum >= 0 ? `+${bpsNum}` : `${bpsNum}`;
  const cleanHash = String(msgHash || '000000000000').replace(/[^a-fA-F0-9]/g, '').slice(0, 12);
  return `SLICEDROP|v1|${cleanId}|${cleanSym}|${usdStr}|${bpsStr}|${cleanHash}`;
}
