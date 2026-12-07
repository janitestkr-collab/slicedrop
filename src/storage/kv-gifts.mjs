/**
 * SliceDrop — KV Gift Store & Edge/Memory TTL Cache
 * Pure ESM (Node 24 + Cloudflare Workers), zero external dependencies.
 *
 * Uses `env.SLICEDROP_GIFTS` KV for gift persistence (`gift:{id}`, 30-day TTL)
 * and uses strictly in-memory TTL + Cloudflare Edge Cache (`caches.default`) for
 * catalog/market caching (never burns KV write quota on catalog reads).
 */

import {
  GIFT_KV_TTL_SECONDS,
  InputValidationError,
  generateGiftId,
} from '../contracts/gift-schema.mjs';

const MEMORY_GIFTS = new Map();
const MEMORY_CACHE = new Map();
const MAX_MEMORY_CACHE_ENTRIES = 256;

function cloneJson(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function pruneMemoryCache() {
  const now = Date.now();
  for (const [k, entry] of MEMORY_CACHE.entries()) {
    if (entry.expiresAt <= now) {
      MEMORY_CACHE.delete(k);
    }
  }
  while (MEMORY_CACHE.size > MAX_MEMORY_CACHE_ENTRIES) {
    const oldestKey = MEMORY_CACHE.keys().next().value;
    if (oldestKey === undefined) break;
    MEMORY_CACHE.delete(oldestKey);
  }
}

function getEdgeCache() {
  try {
    if (typeof caches !== 'undefined' && caches && caches.default) {
      return caches.default;
    }
  } catch {
    // Ignore in environments without Cache API
  }
  return null;
}

function buildEdgeCacheRequest(cacheKey) {
  const safeKey = encodeURIComponent(String(cacheKey));
  return new Request(`https://cache.slicedrop.internal/v1/${safeKey}`, {
    method: 'GET',
  });
}

export function createGiftStore(env = {}) {
  const kv = env?.SLICEDROP_GIFTS;
  const isKvBacked = Boolean(
    kv && typeof kv.get === 'function' && typeof kv.put === 'function'
  );
  const namespace = typeof env?.__memoryNamespace === 'string'
    ? env.__memoryNamespace
    : 'default';

  const giftMemKey = (id) => `${namespace}:gift:${id}`;
  const cacheMemKey = (key) => `${namespace}:cache:${key}`;

  async function saveGift(giftRecord) {
    if (!giftRecord || typeof giftRecord !== 'object') {
      throw new InputValidationError('Gift record must be a valid object.');
    }

    const nowIso = new Date().toISOString();
    const id = String(giftRecord.id || generateGiftId()).trim();
    if (!id || id.length > 64) {
      throw new InputValidationError('Invalid gift id.');
    }

    const normalized = {
      ...giftRecord,
      id,
      status: giftRecord.status || 'wrapped',
      createdAt: giftRecord.createdAt || nowIso,
      updatedAt: nowIso,
      unwrappedAt: giftRecord.unwrappedAt ?? null,
      unwrapCount: Number.isFinite(Number(giftRecord.unwrapCount))
        ? Number(giftRecord.unwrapCount)
        : 0,
    };

    const payload = JSON.stringify(normalized);
    if (isKvBacked) {
      await kv.put(`gift:${id}`, payload, {
        expirationTtl: GIFT_KV_TTL_SECONDS,
      });
    }

    MEMORY_GIFTS.set(giftMemKey(id), {
      value: payload,
      expiresAt: Date.now() + GIFT_KV_TTL_SECONDS * 1000,
    });

    return cloneJson(normalized);
  }

  async function getGift(giftId) {
    const id = String(giftId || '').trim();
    if (!id) return null;

    if (isKvBacked) {
      const raw = await kv.get(`gift:${id}`, { type: 'text' });
      if (!raw) return null;
      try {
        return typeof raw === 'string' ? JSON.parse(raw) : cloneJson(raw);
      } catch {
        return null;
      }
    }

    const entry = MEMORY_GIFTS.get(giftMemKey(id));
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      MEMORY_GIFTS.delete(giftMemKey(id));
      return null;
    }
    try {
      return JSON.parse(entry.value);
    } catch {
      return null;
    }
  }

  async function markGiftUnwrapped(giftId, details = {}) {
    const existing = await getGift(giftId);
    if (!existing) return null;

    const nowIso = new Date().toISOString();
    const safeDetails = details && typeof details === 'object' ? { ...details } : {};
    const targetStatus =
      typeof safeDetails.status === 'string' && safeDetails.status.trim()
        ? safeDetails.status.trim()
        : 'unwrapped';
    // Protect immutable core fields from accidental overwrite
    delete safeDetails.id;
    delete safeDetails.createdAt;
    delete safeDetails.cardId;
    delete safeDetails.amountUsd;
    delete safeDetails.status;

    // Idempotent guard: avoid redundant KV writes if already unwrapped with the same signature
    if (
      String(existing.status || '').toUpperCase() === 'UNWRAPPED' &&
      safeDetails.claimTxSignature &&
      existing.claimTxSignature === safeDetails.claimTxSignature
    ) {
      return cloneJson(existing);
    }

    const updated = {
      ...existing,
      ...safeDetails,
      id: existing.id,
      status: targetStatus,
      unwrappedAt: existing.unwrappedAt || nowIso,
      lastUnwrappedAt: nowIso,
      updatedAt: nowIso,
      unwrapCount: Number(existing.unwrapCount || 0) + 1,
    };

    return saveGift(updated);
  }

  async function getCachedJson(cacheKey) {
    const key = String(cacheKey || '').trim();
    if (!key) return null;

    const memKey = cacheMemKey(key);
    const memEntry = MEMORY_CACHE.get(memKey);
    if (memEntry) {
      if (memEntry.expiresAt > Date.now()) {
        return cloneJson(memEntry.value);
      }
      MEMORY_CACHE.delete(memKey);
    }

    const edgeCache = getEdgeCache();
    if (edgeCache) {
      try {
        const res = await edgeCache.match(buildEdgeCacheRequest(memKey));
        if (res && res.ok) {
          const parsed = await res.json();
          MEMORY_CACHE.set(memKey, {
            value: parsed,
            expiresAt: Date.now() + 30_000,
          });
          return cloneJson(parsed);
        }
      } catch {
        // Ignore edge cache read failures
      }
    }

    return null;
  }

  async function putCachedJson(cacheKey, value, ttlSeconds = 90) {
    const key = String(cacheKey || '').trim();
    if (!key || value === undefined) return;

    const ttl = Math.max(5, Math.min(3600, Math.round(Number(ttlSeconds) || 90)));
    const memKey = cacheMemKey(key);
    const cloned = cloneJson(value);

    pruneMemoryCache();
    MEMORY_CACHE.set(memKey, {
      value: cloned,
      expiresAt: Date.now() + ttl * 1000,
    });

    const edgeCache = getEdgeCache();
    if (edgeCache) {
      try {
        const response = new Response(JSON.stringify(cloned), {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': `public, max-age=${ttl}`,
          },
        });
        await edgeCache.put(buildEdgeCacheRequest(memKey), response);
      } catch {
        // Ignore edge cache write failures
      }
    }
  }

  return {
    saveGift,
    getGift,
    markGiftUnwrapped,
    getCachedJson,
    putCachedJson,
    isKvBacked,
  };
}
