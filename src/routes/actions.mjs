/**
 * SliceDrop — Solana Actions v2.1.3 & Blink 2-Step Unwrap Action Chaining Routes
 * Zero external dependencies; compatible with Node.js 20+/24 and Cloudflare Workers.
 */

import {
  COINGECKO_ATTRIBUTION,
  SOLANA_CONSTANTS,
  InputValidationError,
  getCanonicalCard,
  isValidSolanaAddress,
  isValidSolanaSignature,
  safeDecodePathParam,
} from '../contracts/gift-schema.mjs';
import { getCardById } from '../engine/catalog.mjs';
import { createGiftStore } from '../storage/kv-gifts.mjs';
import {
  getDevnetBlockhash,
  buildUnsignedMemoTransaction,
} from '../solana/ed25519-memo.mjs';
import { buildAndSimulateJupiterSwap } from '../solana/jupiter.mjs';
import {
  jsonResponse,
  readJsonBody,
  resolveRequestOrigin,
  computeGiftLiveValue,
} from './gift-api.mjs';

function formatCompactUsd(amountUsd) {
  const n = Number(amountUsd || 10);
  if (!Number.isFinite(n)) return '10';
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

function buildDemoGiftPreview(card) {
  return {
    id: card.id,
    status: 'WRAPPED',
    isDemoPreview: true,
    cardId: card.id,
    brandName: card.brandName,
    symbol: card.symbol,
    subtitle: card.subtitle,
    mint: card.mint,
    decimals: card.decimals,
    foilTheme: card.foilTheme,
    accentHex: card.accentHex,
    amountUsd: 10,
    currency: 'USD',
    senderName: 'SliceDrop Demo',
    recipientName: 'You',
    note: card.defaultNote,
    purchasePriceUsd: 0,
    referencePriceUsd: 0,
    estimatedSlices: 0,
  };
}

async function loadGiftOrDemo(store, id) {
  const persisted = await store.getGift(id);
  if (persisted) return { gift: persisted, isDemo: false };

  const canonical = getCanonicalCard(id);
  if (canonical) {
    return { gift: buildDemoGiftPreview(canonical), isDemo: true };
  }
  return { gift: null, isDemo: false };
}

export async function handleActionsRequest(request, env = {}, ctx = {}) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();
  const origin = resolveRequestOrigin(request, env);
  const store = createGiftStore(env);

  // 1. GET /actions.json (Solana Actions discovery manifest)
  if (method === 'GET' && path === '/actions.json') {
    return jsonResponse({
      rules: [
        { pathPattern: '/g/*', apiPath: '/api/actions/gift/*' },
        { pathPattern: '/api/actions/*', apiPath: '/api/actions/*' },
      ],
    });
  }

  // 2. POST /api/actions/gift/:id/unwrapped (Step 2 of Action Chaining -> Completed Card)
  const unwrappedMatch =
    method === 'POST' ? path.match(/^\/api\/actions\/gift\/([^/]+)\/unwrapped$/) : null;
  if (unwrappedMatch) {
    const id = safeDecodePathParam(unwrappedMatch[1]);
    const body = await readJsonBody(request);
    const account = typeof body.account === 'string' ? body.account.trim() : '';
    if (!isValidSolanaAddress(account)) {
      throw new InputValidationError('Invalid Solana account public key in action callback.');
    }

    const signature =
      typeof body.signature === 'string' && body.signature.trim() ? body.signature.trim() : null;

    const { gift: existingGift, isDemo } = await loadGiftOrDemo(store, id);
    if (!existingGift) {
      return jsonResponse({ error: 'Gift card not found.', message: 'Gift card not found.' }, 404);
    }

    if (!isDemo && !isValidSolanaSignature(signature)) {
      throw new InputValidationError('Valid Solana transaction signature is required to unwrap gift.');
    }

    let finalGift = existingGift;
    if (!isDemo) {
      const marked = await store.markGiftUnwrapped(id, {
        status: 'UNWRAPPED',
        unwrappedBy: account,
        claimTxSignature: signature,
      });
      if (marked) {
        finalGift = marked;
      }
    } else {
      finalGift = {
        ...existingGift,
        status: 'UNWRAPPED',
        unwrappedBy: account,
        claimTxSignature: signature,
        unwrappedAt: new Date().toISOString(),
      };
    }

    const liveCard = await getCardById({
      cardId: finalGift.cardId,
      env,
      amountUsd: finalGift.amountUsd,
    }).catch(() => null);

    const { currentValueUsd } = computeGiftLiveValue(finalGift, liveCard);
    const amtStr = formatCompactUsd(finalGift.amountUsd);
    const iconUrl = `${origin}/api/card-svg/${encodeURIComponent(id)}`;

    return jsonResponse({
      type: 'completed',
      icon: iconUrl,
      title: `Unwrapped! ${finalGift.brandName} ($${amtStr})`,
      description: `Gift from ${finalGift.senderName} is now unwrapped. Live value: $${currentValueUsd.toFixed(2)}. ${COINGECKO_ATTRIBUTION.text}.`,
      label: 'Gift Unwrapped ✓',
    });
  }

  // 3. GET /api/actions/gift/:id (Step 0: Action metadata card)
  const actionMatch = path.match(/^\/api\/actions\/gift\/([^/]+)$/);
  if (actionMatch && method === 'GET') {
    const id = safeDecodePathParam(actionMatch[1]);
    const { gift } = await loadGiftOrDemo(store, id);
    if (!gift) {
      return jsonResponse({ error: 'Gift card not found.', message: 'Gift card not found.' }, 404);
    }

    const amtStr = formatCompactUsd(gift.amountUsd);
    const encodedId = encodeURIComponent(id);
    const iconUrl = `${origin}/api/card-svg/${encodedId}`;
    const isUnwrapped = String(gift.status || '').toUpperCase() === 'UNWRAPPED';

    return jsonResponse({
      type: 'action',
      icon: iconUrl,
      title: isUnwrapped
        ? `Unwrapped: $${amtStr} ${gift.brandName} Gift Card`
        : `$${amtStr} ${gift.brandName} Gift Card from ${gift.senderName}`,
      description: `“${gift.note}” — Protected by SliceDrop Fair-Price Shield. ${COINGECKO_ATTRIBUTION.text}.`,
      label: 'Unwrap Gift Card',
      links: {
        actions: [
          {
            type: 'transaction',
            label: 'Unwrap & Sign Devnet Receipt',
            href: `/api/actions/gift/${encodedId}`,
          },
          {
            type: 'transaction',
            label: `Buy Matching $${amtStr} on Mainnet`,
            href: `/api/actions/gift/${encodedId}?mode=buy`,
          },
        ],
      },
    });
  }

  // 4. POST /api/actions/gift/:id (Step 1 of Action Chaining -> Transaction + links.next)
  if (actionMatch && method === 'POST') {
    const id = safeDecodePathParam(actionMatch[1]);
    const body = await readJsonBody(request);
    const account = typeof body.account === 'string' ? body.account.trim() : '';
    if (!isValidSolanaAddress(account)) {
      throw new InputValidationError('Invalid Solana account public key.');
    }

    const { gift } = await loadGiftOrDemo(store, id);
    if (!gift) {
      return jsonResponse({ error: 'Gift card not found.', message: 'Gift card not found.' }, 404);
    }

    const mode = String(url.searchParams.get('mode') || '').trim().toLowerCase();
    const amtStr = formatCompactUsd(gift.amountUsd);
    const encodedId = encodeURIComponent(id);
    const nextHref = `/api/actions/gift/${encodedId}/unwrapped`;

    if (mode === 'buy') {
      const swapResult = await buildAndSimulateJupiterSwap({
        inputMint: SOLANA_CONSTANTS.USDC_MINT,
        inputDecimals: SOLANA_CONSTANTS.USDC_DECIMALS,
        outputMint: gift.mint,
        outputDecimals: gift.decimals,
        amountUsd: gift.amountUsd,
        payTokenPriceUsd: 1,
        userPublicKey: account,
        simulateOnly: false,
        env,
      });

      return jsonResponse(
        {
          type: 'transaction',
          transaction: swapResult.swapTransactionBase64,
          message: `Buying a matching $${amtStr} ${gift.brandName} (${gift.symbol}) slice on Solana Mainnet via Jupiter!`,
          links: {
            next: {
              type: 'post',
              href: nextHref,
            },
          },
        },
        200,
        { 'X-Blockchain-Ids': SOLANA_CONSTANTS.MAINNET_CAIP2 }
      );
    }

    // Default mode: unsigned Solana Devnet Claim Memo Transaction
    const recentBlockhash = await getDevnetBlockhash(env?.SOLANA_DEVNET_RPC);
    const accountShort = account.slice(0, 6);
    const cleanGiftId = String(gift.id || id).replace(/[^a-zA-Z0-9_-]/g, '');
    const cleanSym = String(gift.symbol || 'NVDAx').replace(/[^a-zA-Z0-9]/g, '');
    const memoText = `SLICEDROP|v1|UNWRAP|${cleanGiftId}|${cleanSym}|${accountShort}`;

    const tx = buildUnsignedMemoTransaction({
      payerPublicKey: account,
      memoText,
      recentBlockhash,
    });

    return jsonResponse(
      {
        type: 'transaction',
        transaction: tx.unsignedTxBase64,
        message: `Unwrapping your $${amtStr} ${gift.brandName} gift card from ${gift.senderName}!`,
        links: {
          next: {
            type: 'post',
            href: nextHref,
          },
        },
      },
      200,
      { 'X-Blockchain-Ids': SOLANA_CONSTANTS.DEVNET_CAIP2 }
    );
  }

  return jsonResponse({ error: 'Solana Action endpoint not found.', path }, 404);
}
