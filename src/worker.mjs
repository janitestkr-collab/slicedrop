/**
 * SliceDrop — Cloudflare Worker Entrypoint & Request Router
 * Zero external dependencies; works identically in Node.js 20+/24 tests and Cloudflare Workers.
 */

import {
  COINGECKO_ATTRIBUTION,
  SOLANA_ACTIONS_CORS_HEADERS,
  InputValidationError,
  getCanonicalCard,
  safeDecodePathParam,
} from './contracts/gift-schema.mjs';
import { createGiftStore } from './storage/kv-gifts.mjs';
import {
  handleGiftApiRequest,
  jsonResponse,
  resolveRequestOrigin,
} from './routes/gift-api.mjs';
import { handleActionsRequest } from './routes/actions.mjs';

const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self' https://api.coingecko.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
});

function withSecurityHeaders(response) {
  if (!response) return response;
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function escapeHtmlAttr(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatCompactUsd(amountUsd) {
  const n = Number(amountUsd || 10);
  if (!Number.isFinite(n)) return '10';
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

async function handleGiftSharePage(request, env, giftId) {
  const origin = resolveRequestOrigin(request, env);
  const store = createGiftStore(env);
  const gift = await store.getGift(giftId).catch(() => null);
  const canonical = gift ? getCanonicalCard(gift.cardId) : getCanonicalCard(giftId);

  const brandName = gift?.brandName || canonical?.brandName || 'Nvidia';
  const amountStr = formatCompactUsd(gift?.amountUsd || 10);
  const senderName = gift?.senderName || 'A friend';
  const note = gift?.note || canonical?.defaultNote || 'A real slice of the market, wrapped just for you.';
  const encodedId = encodeURIComponent(giftId);

  const ogTitle = `${senderName} sent you a $${amountStr} ${brandName} Gift Card | SliceDrop`;
  const ogDescription = `“${note}” Unwrap in 1 tap with SliceDrop Fair-Price Shield. ${COINGECKO_ATTRIBUTION.text}.`;
  const ogImage = `${origin}/api/card-svg/${encodedId}`;
  const ogUrl = `${origin}/g/${encodedId}`;

  const ogMetaBlock = [
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="SliceDrop" />`,
    `<meta property="og:title" content="${escapeHtmlAttr(ogTitle)}" />`,
    `<meta property="og:description" content="${escapeHtmlAttr(ogDescription)}" />`,
    `<meta property="og:image" content="${escapeHtmlAttr(ogImage)}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:url" content="${escapeHtmlAttr(ogUrl)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtmlAttr(ogTitle)}" />`,
    `<meta name="twitter:description" content="${escapeHtmlAttr(ogDescription)}" />`,
    `<meta name="twitter:image" content="${escapeHtmlAttr(ogImage)}" />`,
  ].join('\n    ');

  if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
    const assetRes = await env.ASSETS.fetch(new Request(`${origin}/index.html`, { method: 'GET' }));
    if (assetRes && assetRes.ok) {
      let html = await assetRes.text();
      // Remove any static OG/Twitter tags to prevent duplicate previews
      html = html.replace(
        /<meta\s+(?:property|name)=["'](?:og:title|og:description|og:image|og:image:width|og:image:height|og:url|og:type|og:site_name|twitter:card|twitter:title|twitter:description|twitter:image)["'][^>]*>\s*/gi,
        ''
      );
      html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtmlAttr(ogTitle)}</title>`);

      if (/<\/head>/i.test(html)) {
        html = html.replace(/<\/head>/i, `    ${ogMetaBlock}\n  </head>`);
      } else {
        html = `${ogMetaBlock}\n${html}`;
      }

      return new Response(html, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'strict-origin-when-cross-origin',
        },
      });
    }
  }

  // Fallback HTML when running outside Workers Assets (e.g., direct Node tests)
  const fallbackHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtmlAttr(ogTitle)}</title>
    ${ogMetaBlock}
  </head>
  <body>
    <main>
      <h1>${escapeHtmlAttr(ogTitle)}</h1>
      <p>${escapeHtmlAttr(ogDescription)}</p>
      <img src="${escapeHtmlAttr(ogImage)}" alt="${escapeHtmlAttr(brandName)} Gift Card" width="600" />
    </main>
  </body>
</html>`;

  return new Response(fallbackHtml, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    },
  });
}

export async function handleRequest(request, env = {}, ctx = {}) {
  const originalMethod = request.method.toUpperCase();
  const isHead = originalMethod === 'HEAD';
  const method = isHead ? 'GET' : originalMethod;
  const effectiveRequest = isHead ? new Request(request.url, { method: 'GET', headers: request.headers }) : request;

  const finalizeHead = (res) => {
    const secured = withSecurityHeaders(res);
    if (!isHead || !secured) return secured;
    return new Response(null, {
      status: secured.status,
      statusText: secured.statusText,
      headers: secured.headers,
    });
  };

  try {
    // Global CORS preflight (Solana Actions v2.1.3 compliant)
    if (originalMethod === 'OPTIONS') {
      return finalizeHead(new Response(null, { status: 204, headers: SOLANA_ACTIONS_CORS_HEADERS }));
    }

    const url = new URL(effectiveRequest.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    // Solana Actions / Blinks routes
    if (path === '/actions.json' || path === '/api/actions' || path.startsWith('/api/actions/')) {
      return finalizeHead(await handleActionsRequest(effectiveRequest, env, ctx));
    }

    // Core Gift API & SVG routes
    if (path === '/api' || path.startsWith('/api/')) {
      return finalizeHead(await handleGiftApiRequest(effectiveRequest, env, ctx));
    }

    // Dynamic OpenGraph Gift Share Page (/g/:id)
    const shareMatch = method === 'GET' ? path.match(/^\/g\/([^/]+)$/) : null;
    if (shareMatch) {
      const giftId = safeDecodePathParam(shareMatch[1]);
      return finalizeHead(await handleGiftSharePage(effectiveRequest, env, giftId));
    }

    if (method === 'GET' && path === '/favicon.ico') {
      return finalizeHead(new Response(null, { status: 204 }));
    }

    // Static assets (Cloudflare Workers Assets binding)
    if (method === 'GET' && env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
      return finalizeHead(await env.ASSETS.fetch(effectiveRequest));
    }

    return finalizeHead(jsonResponse({ error: 'Not found.', path }, 404));
  } catch (err) {
    const invalid = err instanceof InputValidationError;
    const message = invalid ? err.message : 'The gift service is temporarily unavailable. Please retry.';
    const headers = err?.retryAfterSec ? { 'Retry-After': String(err.retryAfterSec) } : {};
    return finalizeHead(jsonResponse({ error: message, message }, invalid ? err.statusCode || 400 : 503, headers));
  }
}

export default {
  async fetch(request, env, ctx) {
    return handleRequest(request, env, ctx);
  },
};
