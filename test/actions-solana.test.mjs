/**
 * SliceDrop — Sub-Worker W2 Verification Suite
 * Pure Node.js (`node:assert/strict`), zero external dependencies.
 * Verifies:
 *   1. Pure WebCrypto Ed25519 Memo tx build + sign + verify + live Devnet RPC honesty
 *   2. Live Mainnet Jupiter Swap v1 build & RPC dry-run simulation (USDC->NVDAx & SOL->GLDx)
 *   3. Full Worker handleRequest routes, Solana Actions v2.1.3 Action Chaining, SVG, OG, & 400 guards
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  SOLANA_CONSTANTS,
  CANONICAL_GIFT_CARDS,
} from '../src/contracts/gift-schema.mjs';
import {
  encodeBase58,
  decodeBase58,
  base64ToBytes,
  getDevnetBlockhash,
  buildUnsignedMemoTransaction,
  signAndBroadcastDevnetMemo,
} from '../src/solana/ed25519-memo.mjs';
import { buildAndSimulateJupiterSwap } from '../src/solana/jupiter.mjs';
import { handleRequest } from '../src/worker.mjs';

const LOCAL_SIGNER_PATH = process.env.DEVNET_SIGNER_KEY_PATH || '';
const ORIGIN = 'https://slicedrop.test';

function loadLocalDevnetSeedSilently() {
  if (typeof process.env.DEVNET_SIGNER_SEED_HEX === 'string' && /^[0-9a-fA-F]{64}$/.test(process.env.DEVNET_SIGNER_SEED_HEX.trim())) {
    return process.env.DEVNET_SIGNER_SEED_HEX.trim();
  }
  try {
    if (!LOCAL_SIGNER_PATH || !fs.existsSync(LOCAL_SIGNER_PATH)) return null;
    const raw = JSON.parse(fs.readFileSync(LOCAL_SIGNER_PATH, 'utf8'));
    if (typeof raw?.seedHex === 'string' && /^[0-9a-fA-F]{64}$/.test(raw.seedHex.trim())) {
      return raw.seedHex.trim();
    }
  } catch {
    // Optional local key file
  }
  return null;
}

async function runTest(name, fn) {
  const t0 = Date.now();
  try {
    const summary = await fn();
    const dt = Date.now() - t0;
    console.log(`PASS [${dt}ms] ${name}${summary ? ` — ${summary}` : ''}`);
  } catch (err) {
    const dt = Date.now() - t0;
    console.error(`FAIL [${dt}ms] ${name}:`, err?.stack || err);
    throw err;
  }
}

async function main() {
  const localSeedHex = loadLocalDevnetSeedSilently();
  const testEnv = {
    __memoryNamespace: `w2-test-${Date.now()}`,
    SOLANA_MAINNET_RPC: 'https://solana-rpc.publicnode.com',
    SOLANA_MAINNET_TOKEN_RPC: 'https://api.mainnet-beta.solana.com',
    SOLANA_DEVNET_RPC: 'https://api.devnet.solana.com',
    PUBLIC_BASE_URL: ORIGIN,
    ...(localSeedHex ? { DEVNET_SIGNER_SEED_HEX: localSeedHex } : {}),
  };

  // 1. Base58 + Pure WebCrypto Ed25519 Devnet Memo + Honest Broadcast
  await runTest('1. Pure WebCrypto Ed25519 Devnet Memo + live blockhash + honest broadcast', async () => {
    const sampleBytes = new Uint8Array([0, 0, 1, 42, 128, 255, 0, 17]);
    assert.deepEqual(decodeBase58(encodeBase58(sampleBytes)), sampleBytes);

    const blockhash = await getDevnetBlockhash(testEnv.SOLANA_DEVNET_RPC);
    assert.equal(typeof blockhash, 'string');
    assert.equal(decodeBase58(blockhash).length, 32);

    const memoText = 'SLICEDROP|v1|sd_unit0001|NVDAx|10.00|+15|abcdef123456';
    const unsigned = buildUnsignedMemoTransaction({
      payerPublicKey: SOLANA_CONSTANTS.DEMO_SIM_WALLET,
      memoText,
      recentBlockhash: blockhash,
    });
    const unsignedBytes = base64ToBytes(unsigned.unsignedTxBase64);
    assert.equal(unsignedBytes[0], 1, 'Expected 1 signature slot');
    for (let i = 1; i <= 64; i++) {
      assert.equal(unsignedBytes[i], 0, 'Unsigned tx signature slot must be 64 zero bytes');
    }
    assert.ok(
      new TextDecoder().decode(unsigned.messageBytes).includes(memoText),
      'Memo text must be encoded inside legacy message bytes'
    );

    // Ephemeral signer (no secret)
    const ephemeralRes = await signAndBroadcastDevnetMemo({
      memoText,
      seedHex: '',
      rpcUrl: testEnv.SOLANA_DEVNET_RPC,
    });
    assert.equal(ephemeralRes.status, 'SIGNED_EPHEMERAL_NO_SECRET');
    assert.equal(ephemeralRes.signatureVerified, true);
    assert.equal(ephemeralRes.broadcast, false);
    assert.equal(ephemeralRes.solscanUrl, null);

    // Real signer (from local file if available)
    if (localSeedHex) {
      const signedRes = await signAndBroadcastDevnetMemo({
        memoText,
        seedHex: localSeedHex,
        rpcUrl: testEnv.SOLANA_DEVNET_RPC,
      });
      assert.equal(signedRes.signerPublicKey, SOLANA_CONSTANTS.DEVNET_SIGNER_PUBKEY);
      assert.equal(signedRes.signatureVerified, true);
      assert.ok(
        signedRes.status === 'CONFIRMED_ON_DEVNET' ||
          signedRes.status === 'SIGNED_VERIFIED_AWAITING_FAUCET',
        `Unexpected Devnet status: ${signedRes.status}`
      );
      if (signedRes.broadcast) {
        assert.ok(signedRes.solscanUrl?.includes('?cluster=devnet'));
      } else {
        assert.equal(signedRes.solscanUrl, null, 'Must never fake Solscan URL when not broadcast');
        assert.equal(signedRes.faucetUrl, 'https://faucet.solana.com');
      }
      return `status=${signedRes.status}, signer=${signedRes.signerPublicKey.slice(0, 8)}..., verified=true`;
    }
    return `ephemeral verified=true (no local key file present)`;
  });

  // 2. Live Mainnet Jupiter buildAndSimulateJupiterSwap (USDC->NVDAx & SOL->GLDx)
  await runTest('2a. Live Mainnet Jupiter Swap & Simulation: USDC -> NVDAx', async () => {
    const nvda = CANONICAL_GIFT_CARDS.find((c) => c.id === 'nvda');
    const res = await buildAndSimulateJupiterSwap({
      inputMint: SOLANA_CONSTANTS.USDC_MINT,
      inputDecimals: SOLANA_CONSTANTS.USDC_DECIMALS,
      outputMint: nvda.mint,
      outputDecimals: nvda.decimals,
      amountUsd: 10,
      payTokenPriceUsd: 1,
      simulateOnly: true,
      env: testEnv,
    });
    assert.equal(res.simulation.passed, true, `Simulation failed: ${JSON.stringify(res.simulation.err)}`);
    assert.equal(res.simulation.err, null);
    assert.ok(res.simulation.unitsConsumed > 0, 'Expected positive compute units consumed');
    assert.ok(res.swapTransactionBase64.length > 100);
    assert.ok(res.quote.outUi > 0);
    assert.ok(res.quote.executionPriceUsd > 0);
    return `CU=${res.simulation.unitsConsumed}, logs=${res.simulation.logsCount}, out=${res.quote.outUi.toFixed(6)} NVDAx @ $${res.quote.executionPriceUsd.toFixed(2)}`;
  });

  await runTest('2b. Live Mainnet Jupiter Swap & Simulation: SOL -> GLDx', async () => {
    const gold = CANONICAL_GIFT_CARDS.find((c) => c.id === 'gold');
    const res = await buildAndSimulateJupiterSwap({
      inputMint: SOLANA_CONSTANTS.WSOL_MINT,
      inputDecimals: SOLANA_CONSTANTS.WSOL_DECIMALS,
      outputMint: gold.mint,
      outputDecimals: gold.decimals,
      amountUsd: 10,
      simulateOnly: true,
      env: testEnv,
    });
    assert.equal(res.simulation.passed, true, `Simulation failed: ${JSON.stringify(res.simulation.err)}`);
    assert.equal(res.simulation.err, null);
    assert.ok(res.simulation.unitsConsumed > 0, 'Expected positive compute units consumed');
    assert.ok(res.swapTransactionBase64.length > 100);
    assert.ok(res.quote.outUi > 0);
    assert.ok(res.quote.executionPriceUsd > 0);
    return `CU=${res.simulation.unitsConsumed}, logs=${res.simulation.logsCount}, in=${res.quote.inUi.toFixed(4)} SOL -> out=${res.quote.outUi.toFixed(6)} GLDx @ $${res.quote.executionPriceUsd.toFixed(2)}`;
  });

  // 3. Full Worker handleRequest End-to-End Flow
  await runTest('3a. OPTIONS /api/actions/gift/nvda & GET /actions.json & GET /api/health', async () => {
    const optRes = await handleRequest(
      new Request(`${ORIGIN}/api/actions/gift/nvda`, { method: 'OPTIONS' }),
      testEnv
    );
    assert.equal(optRes.status, 204);
    assert.equal(optRes.headers.get('X-Action-Version'), '2.1.3');
    assert.equal(optRes.headers.get('Access-Control-Allow-Origin'), '*');
    assert.ok(optRes.headers.get('X-Blockchain-Ids')?.includes(SOLANA_CONSTANTS.DEVNET_CAIP2));

    const manifestRes = await handleRequest(
      new Request(`${ORIGIN}/actions.json`, { method: 'GET' }),
      testEnv
    );
    assert.equal(manifestRes.status, 200);
    assert.equal(manifestRes.headers.get('X-Action-Version'), '2.1.3');
    const manifest = await manifestRes.json();
    assert.ok(Array.isArray(manifest.rules) && manifest.rules.length >= 2);
    assert.equal(manifest.rules[0].pathPattern, '/g/*');
    assert.equal(manifest.rules[0].apiPath, '/api/actions/gift/*');

    const healthRes = await handleRequest(
      new Request(`${ORIGIN}/api/health`, { method: 'GET' }),
      testEnv
    );
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.attribution.text, 'Data powered by CoinGecko');
    return `rules=${manifest.rules.length}, version=${health.version}`;
  });

  let createdGiftId = null;

  await runTest('3b. POST /api/gift/drop -> GET /api/gift/:id -> GET /g/:id (OG)', async () => {
    const dropRes = await handleRequest(
      new Request(`${ORIGIN}/api/gift/drop`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          cardId: 'nvda',
          amountUsd: 10,
          currency: 'USD',
          note: 'Happy birthday! Here is your first real slice of Nvidia.',
          senderName: 'Mina',
          recipientName: 'Alex',
          payTokenSymbol: 'USDC',
        }),
      }),
      testEnv
    );
    assert.equal(dropRes.status, 200);
    const dropped = await dropRes.json();
    assert.ok(dropped.gift?.id?.startsWith('sd_'), 'Expected generated sd_ gift ID');
    assert.equal(dropped.gift.status, 'WRAPPED');
    assert.equal(dropped.shareUrl, `${ORIGIN}/g/${dropped.gift.id}`);
    assert.equal(dropped.blinkUrl, `${ORIGIN}/api/actions/gift/${dropped.gift.id}`);
    assert.ok(dropped.dialToUrl.startsWith('https://dial.to/?action='));
    assert.equal(dropped.devnetReceipt.signatureVerified, true);
    assert.ok(dropped.gift.memoText.startsWith(`SLICEDROP|v1|${dropped.gift.id}|NVDAx|10.00|`));
    createdGiftId = dropped.gift.id;

    // Fetch persisted gift + live price
    const getRes = await handleRequest(
      new Request(`${ORIGIN}/api/gift/${createdGiftId}`, { method: 'GET' }),
      testEnv
    );
    assert.equal(getRes.status, 200);
    const fetched = await getRes.json();
    assert.equal(fetched.gift.id, createdGiftId);
    assert.equal(fetched.gift.status, 'WRAPPED');
    assert.ok(fetched.currentValueUsd > 0);
    assert.ok(typeof fetched.insightLine === 'string' && fetched.insightLine.length > 10);

    // Verify dynamic OpenGraph tags on /g/:id
    const ogRes = await handleRequest(
      new Request(`${ORIGIN}/g/${createdGiftId}`, { method: 'GET' }),
      testEnv
    );
    assert.equal(ogRes.status, 200);
    const ogHtml = await ogRes.text();
    assert.ok(ogHtml.includes('property="og:title"'));
    assert.ok(ogHtml.includes(`property="og:image" content="${ORIGIN}/api/card-svg/${createdGiftId}"`));

    return `giftId=${createdGiftId}, liveVal=$${fetched.currentValueUsd.toFixed(2)}, receipt=${dropped.devnetReceipt.status}`;
  });

  await runTest('3c. Solana Actions v2.1.3 Action Chaining (GET -> POST tx -> POST /unwrapped -> KV state)', async () => {
    assert.ok(createdGiftId, 'Gift must be created in step 3b');

    // Step 0: GET /api/actions/gift/:id
    const getActionRes = await handleRequest(
      new Request(`${ORIGIN}/api/actions/gift/${createdGiftId}`, { method: 'GET' }),
      testEnv
    );
    assert.equal(getActionRes.status, 200);
    assert.equal(getActionRes.headers.get('X-Action-Version'), '2.1.3');
    assert.equal(getActionRes.headers.get('Access-Control-Allow-Origin'), '*');
    const actionMeta = await getActionRes.json();
    assert.equal(actionMeta.type, 'action');
    assert.equal(actionMeta.icon, `${ORIGIN}/api/card-svg/${createdGiftId}`);
    assert.ok(Array.isArray(actionMeta.links?.actions) && actionMeta.links.actions.length === 2);

    // Step 1: POST /api/actions/gift/:id (Default Devnet Memo Unwrap)
    const postActionRes = await handleRequest(
      new Request(`${ORIGIN}/api/actions/gift/${createdGiftId}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ account: SOLANA_CONSTANTS.DEMO_SIM_WALLET }),
      }),
      testEnv
    );
    assert.equal(postActionRes.status, 200);
    assert.equal(postActionRes.headers.get('X-Action-Version'), '2.1.3');
    const txPayload = await postActionRes.json();
    assert.equal(txPayload.type, 'transaction');
    assert.ok(typeof txPayload.transaction === 'string' && txPayload.transaction.length > 80);
    const decodedTx = base64ToBytes(txPayload.transaction);
    assert.equal(decodedTx[0], 1, 'Expected valid unsigned legacy Solana tx');
    assert.equal(txPayload.links?.next?.type, 'post');
    assert.equal(txPayload.links?.next?.href, `/api/actions/gift/${createdGiftId}/unwrapped`);

    // Step 1b: POST /api/actions/gift/:id?mode=buy (Mainnet Jupiter Swap)
    const buyActionRes = await handleRequest(
      new Request(`${ORIGIN}/api/actions/gift/${createdGiftId}?mode=buy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ account: SOLANA_CONSTANTS.DEMO_SIM_WALLET }),
      }),
      testEnv
    );
    assert.equal(buyActionRes.status, 200);
    const buyPayload = await buyActionRes.json();
    assert.equal(buyPayload.type, 'transaction');
    assert.ok(typeof buyPayload.transaction === 'string' && buyPayload.transaction.length > 100);
    assert.equal(buyPayload.links?.next?.href, `/api/actions/gift/${createdGiftId}/unwrapped`);

    // Step 2: POST /api/actions/gift/:id/unwrapped (Chained callback)
    const fakeSig = '5'.repeat(88);
    const completeRes = await handleRequest(
      new Request(`${ORIGIN}/api/actions/gift/${createdGiftId}/unwrapped`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          account: SOLANA_CONSTANTS.DEMO_SIM_WALLET,
          signature: fakeSig,
        }),
      }),
      testEnv
    );
    assert.equal(completeRes.status, 200);
    assert.equal(completeRes.headers.get('X-Action-Version'), '2.1.3');
    const completed = await completeRes.json();
    assert.equal(completed.type, 'completed');
    assert.equal(completed.label, 'Gift Unwrapped ✓');
    assert.ok(completed.title.includes('Unwrapped!'));
    assert.ok(completed.description.includes('Data powered by CoinGecko'));

    // Verify GET /api/gift/:id now reflects UNWRAPPED status
    const afterRes = await handleRequest(
      new Request(`${ORIGIN}/api/gift/${createdGiftId}`, { method: 'GET' }),
      testEnv
    );
    assert.equal(afterRes.status, 200);
    const afterGift = await afterRes.json();
    assert.equal(afterGift.gift.status, 'UNWRAPPED');
    assert.equal(afterGift.gift.unwrappedBy, SOLANA_CONSTANTS.DEMO_SIM_WALLET);
    assert.equal(afterGift.gift.claimTxSignature, fakeSig);

    return `chained GET->POST(memo+buy)->POST(/unwrapped) -> status=${afterGift.gift.status}`;
  });

  await runTest('3d. GET /api/card-svg/:id & /api/gift/quote & /api/gift/build-swap', async () => {
    const svgRes = await handleRequest(
      new Request(`${ORIGIN}/api/card-svg/${createdGiftId}`, { method: 'GET' }),
      testEnv
    );
    assert.equal(svgRes.status, 200);
    assert.ok(svgRes.headers.get('Content-Type')?.includes('image/svg+xml'));
    assert.equal(svgRes.headers.get('Access-Control-Allow-Origin'), '*');
    const svgText = await svgRes.text();
    assert.ok(svgText.includes('<svg'));
    assert.ok(svgText.includes('Nvidia'));
    assert.ok(svgText.includes('UNWRAPPED'));

    const quoteRes = await handleRequest(
      new Request(`${ORIGIN}/api/gift/quote`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cardId: 'gold', amountUsd: 10, payTokenSymbol: 'USDC' }),
      }),
      testEnv
    );
    assert.equal(quoteRes.status, 200);
    const quoteBody = await quoteRes.json();
    assert.ok(quoteBody.quote.outUi > 0);
    assert.ok(quoteBody.fairPrice.status);

    const buildRes = await handleRequest(
      new Request(`${ORIGIN}/api/gift/build-swap`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cardId: 'nvda', amountUsd: 10, payTokenSymbol: 'USDC', simulateOnly: true }),
      }),
      testEnv
    );
    assert.equal(buildRes.status, 200);
    const buildBody = await buildRes.json();
    assert.equal(buildBody.simulation.passed, true);
    assert.equal(buildBody.simulation.err, null);
    assert.ok(buildBody.simulation.unitsConsumed > 0);

    return `svg=${svgText.length}B, buildSwap CU=${buildBody.simulation.unitsConsumed}, fairPrice=${buildBody.fairPrice.status}`;
  });

  await runTest('3e. Input validation guards (invalid account & invalid amountUsd -> HTTP 400)', async () => {
    const badAccRes = await handleRequest(
      new Request(`${ORIGIN}/api/actions/gift/${createdGiftId}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ account: 'not-a-valid-solana-pubkey!!!' }),
      }),
      testEnv
    );
    assert.equal(badAccRes.status, 400);
    assert.equal(badAccRes.headers.get('Access-Control-Allow-Origin'), '*');

    const badUnwrapRes = await handleRequest(
      new Request(`${ORIGIN}/api/actions/gift/${createdGiftId}/unwrapped`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ account: 'bad' }),
      }),
      testEnv
    );
    assert.equal(badUnwrapRes.status, 400);

    const badAmtRes = await handleRequest(
      new Request(`${ORIGIN}/api/gift/drop`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cardId: 'nvda', amountUsd: 9999 }),
      }),
      testEnv
    );
    assert.equal(badAmtRes.status, 400);

    return 'all 400 validation guards passed';
  });

  console.log('\nALL W2 SOLANA & ACTIONS TESTS PASSED (100%)');
}

main().catch(() => {
  process.exit(1);
});
