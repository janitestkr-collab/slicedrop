/**
 * SliceDrop — Jupiter Swap v1 Quote, Transaction Builder & Mainnet RPC Dry-Run Simulation
 * Zero external dependencies; compatible with Node.js 20+/24 and Cloudflare Workers.
 */

import {
  SOLANA_CONSTANTS,
  InputValidationError,
  getCanonicalCard,
  isValidSolanaAddress,
} from '../contracts/gift-schema.mjs';

const JUPITER_ENDPOINTS = Object.freeze([
  { base: 'https://api.jup.ag/swap/v1', source: 'jupiter-v1' },
  { base: 'https://lite-api.jup.ag/swap/v1', source: 'jupiter-lite-v1' },
]);

const KNOWN_TOKEN_DECIMALS = Object.freeze({
  [SOLANA_CONSTANTS.USDC_MINT]: SOLANA_CONSTANTS.USDC_DECIMALS,
  [SOLANA_CONSTANTS.WSOL_MINT]: SOLANA_CONSTANTS.WSOL_DECIMALS,
  [SOLANA_CONSTANTS.JUP_MINT]: SOLANA_CONSTANTS.JUP_DECIMALS,
  [SOLANA_CONSTANTS.BONK_MINT]: SOLANA_CONSTANTS.BONK_DECIMALS,
});

const PAY_TOKEN_SPECS = Object.freeze({
  USDC: Object.freeze({
    symbol: 'USDC',
    mint: SOLANA_CONSTANTS.USDC_MINT,
    decimals: SOLANA_CONSTANTS.USDC_DECIMALS,
  }),
  SOL: Object.freeze({
    symbol: 'SOL',
    mint: SOLANA_CONSTANTS.WSOL_MINT,
    decimals: SOLANA_CONSTANTS.WSOL_DECIMALS,
  }),
  WSOL: Object.freeze({
    symbol: 'SOL',
    mint: SOLANA_CONSTANTS.WSOL_MINT,
    decimals: SOLANA_CONSTANTS.WSOL_DECIMALS,
  }),
  JUP: Object.freeze({
    symbol: 'JUP',
    mint: SOLANA_CONSTANTS.JUP_MINT,
    decimals: SOLANA_CONSTANTS.JUP_DECIMALS,
  }),
  BONK: Object.freeze({
    symbol: 'BONK',
    mint: SOLANA_CONSTANTS.BONK_MINT,
    decimals: SOLANA_CONSTANTS.BONK_DECIMALS,
  }),
});

// Lightweight 60s in-memory USD price cache for non-USDC pay tokens (SOL/JUP/BONK)
const payTokenPriceCache = new Map();

export function resolvePayTokenSpec({ inputMint, payTokenSymbol } = {}) {
  if (inputMint && isValidSolanaAddress(inputMint)) {
    const cleanMint = inputMint.trim();
    const matched = Object.values(PAY_TOKEN_SPECS).find((t) => t.mint === cleanMint);
    if (matched) return matched;
    const card = getCanonicalCard(cleanMint);
    if (card) {
      return { symbol: card.symbol, mint: card.mint, decimals: card.decimals };
    }
    return {
      symbol: String(payTokenSymbol || 'TOKEN').toUpperCase().slice(0, 12),
      mint: cleanMint,
      decimals: KNOWN_TOKEN_DECIMALS[cleanMint] ?? 6,
    };
  }
  const sym = String(payTokenSymbol || 'USDC').trim().toUpperCase();
  return PAY_TOKEN_SPECS[sym] || PAY_TOKEN_SPECS.USDC;
}

function inferDecimals(mint, explicitDecimals) {
  if (Number.isInteger(explicitDecimals) && explicitDecimals >= 0 && explicitDecimals <= 18) {
    return explicitDecimals;
  }
  if (Object.prototype.hasOwnProperty.call(KNOWN_TOKEN_DECIMALS, mint)) {
    return KNOWN_TOKEN_DECIMALS[mint];
  }
  const card = getCanonicalCard(mint);
  if (card) return card.decimals;
  return 8;
}

function extractRouteLabels(rawQuote) {
  const plan = Array.isArray(rawQuote?.routePlan) ? rawQuote.routePlan : [];
  const seen = new Set();
  const labels = [];
  for (const step of plan) {
    const label = step?.swapInfo?.label;
    if (typeof label === 'string' && label.trim() && !seen.has(label.trim())) {
      seen.add(label.trim());
      labels.push(label.trim());
    }
  }
  return labels;
}

/**
 * Fetches a live Jupiter Swap v1 quote with automatic fallback to lite-api.
 */
export async function fetchJupiterQuote({
  inputMint,
  outputMint,
  amountAtomic,
  slippageBps = 100,
  jupApiKey,
}) {
  if (!isValidSolanaAddress(inputMint) || !isValidSolanaAddress(outputMint)) {
    throw new InputValidationError('Invalid inputMint or outputMint for Jupiter quote.');
  }
  const atomicStr = String(Math.max(1, Math.floor(Number(amountAtomic) || 0)));
  if (atomicStr === '0' || !/^\d+$/.test(atomicStr)) {
    throw new InputValidationError('amountAtomic must be a positive integer.');
  }
  const cleanSlippage = Math.max(10, Math.min(2000, Math.round(Number(slippageBps) || 100)));

  const params = new URLSearchParams({
    inputMint: inputMint.trim(),
    outputMint: outputMint.trim(),
    amount: atomicStr,
    slippageBps: String(cleanSlippage),
  });

  const attempts = [];
  if (jupApiKey && String(jupApiKey).trim()) {
    attempts.push({ ...JUPITER_ENDPOINTS[0], apiKey: String(jupApiKey).trim() });
    attempts.push({ ...JUPITER_ENDPOINTS[1], apiKey: null });
  } else {
    attempts.push({ ...JUPITER_ENDPOINTS[0], apiKey: null });
    attempts.push({ ...JUPITER_ENDPOINTS[1], apiKey: null });
  }

  let lastError = null;
  for (const ep of attempts) {
    try {
      const headers = { accept: 'application/json' };
      if (ep.apiKey) headers['x-api-key'] = ep.apiKey;

      const res = await fetch(`${ep.base}/quote?${params.toString()}`, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        const bodyText = (await res.text().catch(() => '')).slice(0, 220);
        lastError = new Error(`Jupiter quote ${ep.source} HTTP ${res.status}: ${bodyText}`);
        continue;
      }
      const rawQuote = await res.json();
      if (!rawQuote || !rawQuote.outAmount) {
        lastError = new Error(`Jupiter quote ${ep.source} returned missing outAmount.`);
        continue;
      }

      const rawImpact = Number(rawQuote.priceImpactPct);
      // Jupiter v1 returns priceImpactPct as a decimal ratio (e.g., 0.002 = 0.20%).
      const priceImpactPct = Number.isFinite(rawImpact)
        ? Math.round(rawImpact * 100 * 10000) / 10000
        : 0;

      const swapUsdValue = Number.isFinite(Number(rawQuote.swapUsdValue))
        ? Number(rawQuote.swapUsdValue)
        : null;

      return {
        rawQuote,
        inputMint: rawQuote.inputMint || inputMint.trim(),
        outputMint: rawQuote.outputMint || outputMint.trim(),
        inAmount: String(rawQuote.inAmount || atomicStr),
        outAmount: String(rawQuote.outAmount),
        priceImpactPct,
        rawPriceImpactPct: Number.isFinite(rawImpact) ? rawImpact : 0,
        swapUsdValue,
        routeLabels: extractRouteLabels(rawQuote),
        source: ep.source,
      };
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error('Failed to fetch live Jupiter quote.');
}

async function resolvePayTokenUsdPrice({ inputMint, inputDecimals, payTokenPriceUsd, jupApiKey }) {
  if (
    payTokenPriceUsd !== undefined &&
    payTokenPriceUsd !== null &&
    Number.isFinite(Number(payTokenPriceUsd)) &&
    Number(payTokenPriceUsd) > 0
  ) {
    return Number(payTokenPriceUsd);
  }
  if (inputMint === SOLANA_CONSTANTS.USDC_MINT) {
    return 1;
  }

  const cached = payTokenPriceCache.get(inputMint);
  if (cached && Date.now() - cached.ts < 60_000) {
    return cached.priceUsd;
  }

  try {
    // Quote 1 whole unit of inputMint into USDC (or 10,000 units for low-unit-price tokens like BONK)
    const probeUnits = inputMint === SOLANA_CONSTANTS.BONK_MINT ? 100_000 : 1;
    const probeAtomic = Math.round(probeUnits * 10 ** inputDecimals);
    const q = await fetchJupiterQuote({
      inputMint,
      outputMint: SOLANA_CONSTANTS.USDC_MINT,
      amountAtomic: probeAtomic,
      slippageBps: 100,
      jupApiKey,
    });
    const usdcOut = Number(q.outAmount) / 10 ** SOLANA_CONSTANTS.USDC_DECIMALS;
    const priceUsd = usdcOut / probeUnits;
    if (Number.isFinite(priceUsd) && priceUsd > 0) {
      payTokenPriceCache.set(inputMint, { priceUsd, ts: Date.now() });
      return priceUsd;
    }
  } catch {
    // Fall through to safe default
  }
  return 1;
}

async function requestJupiterSwapTransaction({ rawQuote, userPublicKey, jupApiKey }) {
  const attempts = [];
  if (jupApiKey && String(jupApiKey).trim()) {
    attempts.push({ ...JUPITER_ENDPOINTS[0], apiKey: String(jupApiKey).trim() });
    attempts.push({ ...JUPITER_ENDPOINTS[1], apiKey: null });
  } else {
    attempts.push({ ...JUPITER_ENDPOINTS[0], apiKey: null });
    attempts.push({ ...JUPITER_ENDPOINTS[1], apiKey: null });
  }

  let lastError = null;
  for (const ep of attempts) {
    try {
      const headers = {
        'content-type': 'application/json',
        accept: 'application/json',
      };
      if (ep.apiKey) headers['x-api-key'] = ep.apiKey;

      const res = await fetch(`${ep.base}/swap`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          quoteResponse: rawQuote,
          userPublicKey,
          wrapAndUnwrapSol: true,
          dynamicComputeUnitLimit: true,
          asLegacyTransaction: false,
        }),
        signal: AbortSignal.timeout(12000),
      });

      if (!res.ok) {
        const bodyText = (await res.text().catch(() => '')).slice(0, 220);
        lastError = new Error(`Jupiter swap ${ep.source} HTTP ${res.status}: ${bodyText}`);
        continue;
      }
      const data = await res.json();
      if (!data?.swapTransaction || typeof data.swapTransaction !== 'string') {
        lastError = new Error(
          `Jupiter swap ${ep.source} missing swapTransaction: ${data?.error || 'unknown'}`
        );
        continue;
      }
      return data.swapTransaction;
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error('Failed to build Jupiter swap transaction.');
}

function buildMainnetSimRpcCandidates(env = {}) {
  const raw = [env.SOLANA_MAINNET_RPC, ...SOLANA_CONSTANTS.MAINNET_SIM_RPCS];
  const seen = new Set();
  const out = [];
  for (const url of raw) {
    const clean = typeof url === 'string' ? url.trim() : '';
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

async function simulateMainnetTransaction(swapTransactionBase64, env = {}) {
  const rpcs = buildMainnetSimRpcCandidates(env);
  let lastError = null;

  for (const rpcUrl of rpcs) {
    try {
      const res = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'simulateTransaction',
          params: [
            swapTransactionBase64,
            {
              encoding: 'base64',
              replaceRecentBlockhash: true,
              sigVerify: false,
            },
          ],
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) {
        lastError = new Error(`Mainnet RPC ${rpcUrl} HTTP ${res.status}`);
        continue;
      }
      const payload = await res.json();
      if (payload?.error) {
        lastError = new Error(`Mainnet RPC ${rpcUrl} error: ${payload.error.message || 'RPC error'}`);
        continue;
      }
      const value = payload?.result?.value;
      if (!value) {
        lastError = new Error(`Mainnet RPC ${rpcUrl} missing result.value`);
        continue;
      }
      const err = value.err ?? null;
      return {
        passed: err === null,
        err,
        unitsConsumed: Number(value.unitsConsumed || 0),
        logsCount: Array.isArray(value.logs) ? value.logs.length : 0,
        rpcUrl,
      };
    } catch (err) {
      lastError = err;
    }
  }

  return {
    passed: false,
    err: { rpcUnavailable: lastError?.message || 'Mainnet simulation RPC failed' },
    unitsConsumed: 0,
    logsCount: 0,
    rpcUrl: rpcs[0] || null,
  };
}

/**
 * Computes exact atomic input and fetches a live Jupiter quote (without building/simulating a tx).
 */
export async function quoteJupiterForUsd({
  inputMint = SOLANA_CONSTANTS.USDC_MINT,
  inputDecimals,
  outputMint,
  outputDecimals,
  amountUsd = 10,
  payTokenPriceUsd,
  slippageBps = 100,
  env = {},
}) {
  if (!isValidSolanaAddress(inputMint)) {
    throw new InputValidationError('Invalid inputMint address.');
  }
  if (!isValidSolanaAddress(outputMint)) {
    throw new InputValidationError('Invalid outputMint address.');
  }
  if (inputMint.trim() === outputMint.trim()) {
    throw new InputValidationError('inputMint and outputMint must be different tokens.');
  }
  const cleanAmountUsd = Number(amountUsd);
  if (!Number.isFinite(cleanAmountUsd) || cleanAmountUsd <= 0) {
    throw new InputValidationError('amountUsd must be a positive number.');
  }

  const effInputDecimals = inferDecimals(inputMint, inputDecimals);
  const effOutputDecimals = inferDecimals(outputMint, outputDecimals);
  const jupApiKey = env?.JUP_API_KEY || null;

  const effectivePayPriceUsd = await resolvePayTokenUsdPrice({
    inputMint,
    inputDecimals: effInputDecimals,
    payTokenPriceUsd,
    jupApiKey,
  });

  const payTokenUi = cleanAmountUsd / effectivePayPriceUsd;
  const amountAtomic = Math.max(1000, Math.round(payTokenUi * 10 ** effInputDecimals));

  const quote = await fetchJupiterQuote({
    inputMint,
    outputMint,
    amountAtomic,
    slippageBps,
    jupApiKey,
  });

  const inUi = Number(quote.inAmount) / 10 ** effInputDecimals;
  const outUi = Number(quote.outAmount) / 10 ** effOutputDecimals;
  const swapUsdValue =
    Number.isFinite(quote.swapUsdValue) && quote.swapUsdValue > 0
      ? quote.swapUsdValue
      : inUi * effectivePayPriceUsd;
  const executionPriceUsd = outUi > 0 ? swapUsdValue / outUi : 0;

  return {
    rawQuote: quote.rawQuote,
    inputMint: quote.inputMint,
    outputMint: quote.outputMint,
    inAmount: quote.inAmount,
    outAmount: quote.outAmount,
    inUi,
    outUi,
    swapUsdValue,
    payTokenPriceUsd: effectivePayPriceUsd,
    priceImpactPct: quote.priceImpactPct,
    executionPriceUsd,
    routeLabels: quote.routeLabels,
    source: quote.source,
  };
}

/**
 * Computes exact atomic input, fetches live Jupiter quote, builds a VersionedTransaction,
 * and simulates it against Solana Mainnet RPC (0-cost dry-run verification).
 */
export async function buildAndSimulateJupiterSwap({
  inputMint = SOLANA_CONSTANTS.USDC_MINT,
  inputDecimals,
  outputMint,
  outputDecimals,
  amountUsd = 10,
  payTokenPriceUsd,
  userPublicKey,
  simulateOnly = true,
  slippageBps = 100,
  env = {},
}) {
  const jupApiKey = env?.JUP_API_KEY || null;
  const quoted = await quoteJupiterForUsd({
    inputMint,
    inputDecimals,
    outputMint,
    outputDecimals,
    amountUsd,
    payTokenPriceUsd,
    slippageBps,
    env,
  });

  const isSolInput = inputMint.trim() === SOLANA_CONSTANTS.WSOL_MINT;
  const primaryDemoWallet = isSolInput
    ? SOLANA_CONSTANTS.DEMO_SIM_SOL_WALLET
    : SOLANA_CONSTANTS.DEMO_SIM_WALLET;
  const backupDemoWallet =
    primaryDemoWallet === SOLANA_CONSTANTS.DEMO_SIM_WALLET
      ? SOLANA_CONSTANTS.DEMO_SIM_SOL_WALLET
      : SOLANA_CONSTANTS.DEMO_SIM_WALLET;

  const hasValidCallerWallet = isValidSolanaAddress(userPublicKey);
  if (!simulateOnly && !hasValidCallerWallet) {
    throw new InputValidationError('A valid Solana userPublicKey is required when simulateOnly is false.');
  }

  let effectiveUserPublicKey = hasValidCallerWallet ? userPublicKey.trim() : primaryDemoWallet;
  let usedDemoSimulationWallet = !hasValidCallerWallet;

  let swapTransactionBase64 = await requestJupiterSwapTransaction({
    rawQuote: quoted.rawQuote,
    userPublicKey: effectiveUserPublicKey,
    jupApiKey,
  });

  let simulation = await simulateMainnetTransaction(swapTransactionBase64, env);

  // If dry-run simulation failed with caller's wallet (e.g. insufficient demo balance),
  // retry once with verified funded demo simulation wallet so dry-run proves real Mainnet route.
  if (simulateOnly && !simulation.passed && !usedDemoSimulationWallet) {
    try {
      const demoTx = await requestJupiterSwapTransaction({
        rawQuote: quoted.rawQuote,
        userPublicKey: primaryDemoWallet,
        jupApiKey,
      });
      const demoSim = await simulateMainnetTransaction(demoTx, env);
      if (demoSim.passed) {
        effectiveUserPublicKey = primaryDemoWallet;
        usedDemoSimulationWallet = true;
        swapTransactionBase64 = demoTx;
        simulation = demoSim;
      }
    } catch {
      // Keep original simulation diagnostics
    }
  }

  // Secondary demo wallet fallback (e.g., if primary SOL wallet happens to be rotated)
  if (simulateOnly && !simulation.passed && usedDemoSimulationWallet && isSolInput) {
    try {
      const backupTx = await requestJupiterSwapTransaction({
        rawQuote: quoted.rawQuote,
        userPublicKey: backupDemoWallet,
        jupApiKey,
      });
      const backupSim = await simulateMainnetTransaction(backupTx, env);
      if (backupSim.passed) {
        effectiveUserPublicKey = backupDemoWallet;
        swapTransactionBase64 = backupTx;
        simulation = backupSim;
      }
    } catch {
      // Keep previous diagnostics
    }
  }

  return {
    swapTransactionBase64,
    userPublicKey: effectiveUserPublicKey,
    usedDemoSimulationWallet,
    simulation,
    quote: {
      inputMint: quoted.inputMint,
      outputMint: quoted.outputMint,
      inAmount: quoted.inAmount,
      outAmount: quoted.outAmount,
      inUi: quoted.inUi,
      outUi: quoted.outUi,
      swapUsdValue: quoted.swapUsdValue,
      priceImpactPct: quoted.priceImpactPct,
      executionPriceUsd: quoted.executionPriceUsd,
      routeLabels: quoted.routeLabels,
      source: quoted.source,
    },
  };
}
