import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/worker.mjs';
import { evaluateFairPrice } from '../src/engine/fair-price.mjs';
import { validateAmountUsd } from '../src/contracts/gift-schema.mjs';
import { computeGiftLiveValue } from '../src/routes/gift-api.mjs';

test('a reference alone cannot certify the price a recipient would get', () => {
  for (const executionPriceUsd of [null, 0, NaN, Infinity, undefined]) {
    const result = evaluateFairPrice({ referencePriceUsd: 100, executionPriceUsd });
    assert.equal(result.status, 'UNAVAILABLE');
    assert.equal(result.diffPct, null);
    assert.equal(result.dataAvailable, false);
  }
  assert.equal(evaluateFairPrice({ referencePriceUsd: 100, executionPriceUsd: 100 }).status, 'FAIR');
});

test('gift amounts reject coercion, overprecision and exponents before a quote', () => {
  for (const bad of [true, [5], {}, '0x10', '1e2', 1.234, 0, -1, 501, 'NaN']) {
    assert.throws(() => validateAmountUsd(bad), /amount/i);
  }
  assert.equal(validateAmountUsd('19.95'), 19.95);
  assert.equal(validateAmountUsd(null), 10);
});

test('a different rotating pick is never a price update for the original mint', () => {
  const gift = { mint: 'A', amountUsd: 10, estimatedSlices: 0.1 };
  const stale = computeGiftLiveValue(gift, { mint: 'B', referencePriceUsd: 125 });
  assert.equal(stale.valuationAvailable, false);
  assert.equal(stale.currentValueUsd, 10);
  const same = computeGiftLiveValue(gift, { mint: 'A', referencePriceUsd: 125 });
  assert.equal(same.valuationAvailable, true);
  assert.equal(same.currentValueUsd, 12.5);
  assert.equal(same.valueChangePct, 25);
});

test('weekend scenario is labelled and cannot turn a real missing quote into a verified route', () => {
  const simulated = evaluateFairPrice({ card: { assetClass: 'stock' }, referencePriceUsd: 100, simulateWeekend: true });
  assert.equal(simulated.simulatedWeekendPreview, true);
  assert.equal(simulated.status, 'MARKUP_WARNING');
  assert.equal(simulated.dataAvailable, false);
});

test('the main page and HEAD enforce the same browser protections', async () => {
  const env = { ASSETS: { fetch: async () => new Response('<main></main>', {
    headers: { 'content-type': 'text/html' }
  }) } };
  for (const method of ['GET', 'HEAD']) {
    const res = await worker.fetch(new Request('https://local.test/', { method }), env, {});
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(res.headers.has('referrer-policy'));
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
    if (method === 'HEAD') assert.equal(await res.text(), '');
  }
});

test('thresholds classify exact decimal cents without binary rounding drift', () => {
  for (const [quote, status] of [[1.015, 'MARKUP_WARNING'], [1.0075, 'ELEVATED'], [0.995, 'DISCOUNT']]) {
    assert.equal(evaluateFairPrice({ referencePriceUsd: 1, executionPriceUsd: quote }).status, status);
  }
  const noQuote = computeGiftLiveValue({ mint: 'A', amountUsd: 5, referencePriceUsd: 20, purchasePriceUsd: 0 },
    { mint: 'A', referencePriceUsd: 30 });
  assert.equal(noQuote.valuationAvailable, false);
});

test('local preview runs the Worker without credentials and serves only public assets', async t => {
  const { startPreview } = await import('../src/local.mjs');
  const { origin, server } = await startPreview(0);
  t.after(() => server.close());
  const r = await fetch(origin);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(await r.text(), /app\.js/);
  assert.equal((await fetch(origin + '/api/health')).status, 200);
  assert.equal((await fetch(origin + '/app.js')).status, 200);
  for (const path of ['/package.json', '/.env.example', '/src/worker.mjs', '/%2e%2e%2f.env']) {
    assert.equal((await fetch(origin + path)).status, 404);
  }
  const offsite = await fetch(origin + '/', { method: 'POST', headers: { Origin: 'https://unknown.invalid' } });
  assert.equal(offsite.status, 403);
});

test('quotes must match the requested mints and exact atomic input before simulation', async t => {
  const { fetchJupiterQuote } = await import('../src/solana/jupiter.mjs');
  const { SOLANA_CONSTANTS: coin } = await import('../src/contracts/gift-schema.mjs');
  const params = { inputMint: coin.USDC_MINT, outputMint: coin.WSOL_MINT, amountAtomic: 10000000 };
  let fields;
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    inputMint: params.inputMint, outputMint: params.outputMint, inAmount: '10000000',
    outAmount: '50000000', priceImpactPct: '0.001', routePlan: [{ swapInfo: { label: 'Pool A' } }],
    ...fields,
  }));
  for (fields of [{ outAmount: '0' }, { inAmount: '1' }, { inputMint: coin.JUP_MINT },
    { outputMint: coin.BONK_MINT }, { outAmount: '1.23' }, { priceImpactPct: null }]) {
    await assert.rejects(fetchJupiterQuote(params));
  }
  fields = {};
  const quote = await fetchJupiterQuote(params);
  assert.equal(quote.priceImpactPct, 0.1);
  assert.equal(quote.outAmount, '50000000');
  for (const amountAtomic of [0, -10, NaN, 0.99, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(fetchJupiterQuote({ ...params, amountAtomic }));
  }
});

test('rate limits are shared across quote and build, with no dollar peg for an unpriced token', async t => {
  const { fetchJupiterQuote, quoteJupiterForUsd } = await import('../src/solana/jupiter.mjs');
  const { SOLANA_CONSTANTS: coin } = await import('../src/contracts/gift-schema.mjs');
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(new URL(url).searchParams.get('outputMint'));
    return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
  });
  const isLimited = err => err.retryAfterSec > 0 && err.retryAfterSec <= 60;
  await assert.rejects(quoteJupiterForUsd({ inputMint: coin.WSOL_MINT, outputMint: coin.JUP_MINT, amountUsd: 5 }), isLimited);
  assert.deepEqual(calls, [coin.USDC_MINT, coin.USDC_MINT]);
  await assert.rejects(fetchJupiterQuote({ inputMint: coin.WSOL_MINT, outputMint: coin.JUP_MINT, amountAtomic: 5000000 }), isLimited);
  assert.equal(calls.length, 2);
});

test('a temporary builder outage can recover without changing the order or the user', async t => {
  const { buildAndSimulateJupiterSwap } = await import('../src/solana/jupiter.mjs');
  const { SOLANA_CONSTANTS: coin } = await import('../src/contracts/gift-schema.mjs');
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/quote')) return Response.json({
      inputMint: coin.USDC_MINT, outputMint: coin.WSOL_MINT, inAmount: '5000000',
      outAmount: '25000000', priceImpactPct: '0', routePlan: [{ swapInfo: { label: 'Pool A' } }],
    });
    if (path.endsWith('/swap')) {
      requests.push(JSON.parse(options.body));
      if (requests.length <= 2) return new Response(null, { status: 503 });
      return Response.json({ swapTransaction: 'AA==', lastValidBlockHeight: 123 });
    }
    assert.equal(JSON.parse(options.body).method, 'simulateTransaction');
    return Response.json({ result: { value: { err: null, unitsConsumed: 40000 } } });
  });
  const result = await buildAndSimulateJupiterSwap({
    inputMint: coin.USDC_MINT, outputMint: coin.WSOL_MINT, amountUsd: 5,
    userPublicKey: coin.DEMO_SIM_WALLET, simulateOnly: false,
  });
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[2], requests[0]);
  assert.equal(requests[2].userPublicKey, coin.DEMO_SIM_WALLET);
  assert.equal(result.simulation.passed, true);
});
